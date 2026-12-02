import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { appendFile } from "node:fs/promises";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ChildActivitySummary } from "../orchestrator/events.ts";
import type { RunUsage } from "./usage.ts";

export type SubagentActivityPhase = "starting" | "active" | "waiting" | "done";
export type SubagentActivityScope = "agent" | "provider" | "streaming" | "tool";

export interface RpcChildProcess extends EventEmitter {
	stdin: NodeJS.WritableStream | null;
	stdout: NodeJS.ReadableStream | null;
	stderr: NodeJS.ReadableStream | null;
	pid?: number;
	killed?: boolean;
	exitCode?: number | null;
	kill(signal?: NodeJS.Signals | number): boolean;
}

export interface SpawnRpcOptions {
	command: string;
	args: string[];
	cwd: string;
	env: Record<string, string | undefined>;
}

export type SpawnRpcFn = (options: SpawnRpcOptions) => RpcChildProcess;

export function defaultSpawnRpc(options: SpawnRpcOptions): RpcChildProcess {
	return spawn(options.command, options.args, {
		cwd: options.cwd,
		env: options.env,
		stdio: ["pipe", "pipe", "pipe"],
	});
}

export interface RpcResponse {
	id?: string;
	type: "response";
	command: string;
	success: boolean;
	data?: Record<string, unknown>;
	error?: string;
}

export interface RpcStreamEvent {
	runId: string;
	ts: number;
	seq?: number;
	record: Record<string, unknown>;
}

export interface RpcLiveSnapshot {
	turns: number;
	phase: SubagentActivityPhase;
	toolName?: string;
	scope?: string;
	usage?: RunUsage;
	activitySummary?: ChildActivitySummary;
	sessionFile?: string;
	sessionId?: string;
}

export interface RpcSettledPayload {
	status: "completed" | "failed";
	output: string;
	error?: string;
	stopReason?: string;
	provider?: string;
	model?: string;
	usage?: RunUsage;
	activitySummary?: ChildActivitySummary;
	sessionFile?: string;
}

export interface RpcWorkerUiHooks {
	onWorkerUiPromptStart?: (info: {
		runId: string;
		requestId: string;
		method: string;
		title?: string;
	}) => void | Promise<void>;
	onWorkerUiPromptEnd?: (info: {
		runId: string;
		requestId: string;
		method: string;
	}) => void | Promise<void>;
}

export interface RpcSupervisorOptions {
	runId: string;
	runDir: string;
	command: string;
	args: string[];
	cwd: string;
	env: Record<string, string | undefined>;
	initialPrompt: string;
	maxTurns?: number;
	spawnRpc?: SpawnRpcFn;
	getCtx?: () => ExtensionContext | undefined;
	isShuttingDown?: () => boolean;
	uiHooks?: RpcWorkerUiHooks;
	terminateGraceMs?: number;
	onState?: (state: { sessionFile?: string; sessionId?: string }) => void | Promise<void>;
	onSnapshot?: (snapshot: RpcLiveSnapshot) => void | Promise<void>;
	onStreamEvent?: (event: RpcStreamEvent) => void;
	onSettled?: (payload: RpcSettledPayload) => void | Promise<void>;
	onInterrupted?: (info: { stopReason?: string; usage?: RunUsage; activitySummary?: ChildActivitySummary }) => void | Promise<void>;
	onUnexpectedExit?: (info: {
		code: number | null;
		signal: NodeJS.Signals | null;
		stderrTail: string;
		usage?: RunUsage;
		activitySummary?: ChildActivitySummary;
	}) => void | Promise<void>;
}

export interface RpcWorkerHandle {
	readonly runId: string;
	readonly alive: boolean;
	steer(message: string): Promise<RpcResponse>;
	followUp(message: string): Promise<RpcResponse>;
	prompt(message: string): Promise<RpcResponse>;
	interrupt(): Promise<void>;
	cancel(): Promise<void>;
	getSnapshot(): RpcLiveSnapshot;
}

const STREAM_FILE_NAME = "stream.jsonl";
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_TERMINATE_GRACE_MS = 500;
const MAX_STDERR_BYTES = 4096;
const MAX_STDOUT_LINE_BYTES = 4 * 1024 * 1024;
const MAX_PASSED_COMMANDS = 50;
const MAX_PASSED_COMMAND_CHARS = 200;

function addUsage(base: RunUsage | undefined, delta: RunUsage, totalTurns: number): RunUsage {
	return {
		input: (base?.input ?? 0) + delta.input,
		output: (base?.output ?? 0) + delta.output,
		cacheRead: (base?.cacheRead ?? 0) + delta.cacheRead,
		cacheWrite: (base?.cacheWrite ?? 0) + delta.cacheWrite,
		totalTokens: (base?.totalTokens ?? 0) + delta.totalTokens,
		cost: (base?.cost ?? 0) + delta.cost,
		turns: totalTurns,
	};
}

function countTextLines(text: unknown): number {
	if (typeof text !== "string" || text.length === 0) return 0;
	const lines = text.split("\n");
	if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

export function createChildActivityTracker(now: () => number = Date.now) {
	const inFlight = new Map<string, { toolName: string; args: unknown }>();
	const editedFiles = new Map<string, { changedLines: number; lastEditAt: number }>();
	const passedCommands: { command: string; at: number }[] = [];
	let lastEditAt: number | undefined;

	return {
		onStart(event: { toolCallId?: unknown; toolName?: unknown; args?: unknown }): void {
			if (typeof event.toolCallId !== "string" || event.toolCallId.length === 0) return;
			const toolName = typeof event.toolName === "string" ? event.toolName : "";
			inFlight.set(event.toolCallId, { toolName, args: event.args });
		},
		onEnd(event: { toolCallId?: unknown; toolName?: unknown; isError?: unknown; args?: unknown }): void {
			const callId = typeof event.toolCallId === "string" && event.toolCallId.length > 0 ? event.toolCallId : undefined;
			const started = callId ? inFlight.get(callId) : undefined;
			if (callId) inFlight.delete(callId);
			if (event.isError === true) return;
			const toolName =
				typeof event.toolName === "string" && event.toolName.length > 0
					? event.toolName
					: started?.toolName ?? "";
			const args = isRecord(event.args) ? event.args : started?.args;
			if (!isRecord(args)) return;

			if (toolName === "edit" || toolName === "write") {
				const filePath = typeof args.path === "string" ? args.path.trim() : "";
				if (!filePath) return;
				let changedLines = 0;
				if (toolName === "edit") {
					if (Array.isArray(args.edits)) {
						for (const item of args.edits) {
							if (!isRecord(item)) continue;
							changedLines += Math.max(countTextLines(item.oldText), countTextLines(item.newText));
						}
					} else {
						changedLines = Math.max(countTextLines(args.oldText), countTextLines(args.newText));
					}
				} else {
					changedLines = countTextLines(args.content);
				}
				const editedAt = now();
				const prev = editedFiles.get(filePath);
				editedFiles.set(filePath, {
					changedLines: (prev?.changedLines ?? 0) + changedLines,
					lastEditAt: editedAt,
				});
				lastEditAt = editedAt;
				return;
			}

			if (toolName === "bash" || toolName === "powershell") {
				const rawCommand = typeof args.command === "string" ? args.command.trim() : "";
				if (!rawCommand) return;
				passedCommands.push({
					command: rawCommand.slice(0, MAX_PASSED_COMMAND_CHARS),
					at: now(),
				});
				if (passedCommands.length > MAX_PASSED_COMMANDS) {
					passedCommands.splice(0, passedCommands.length - MAX_PASSED_COMMANDS);
				}
			}
		},
		getSummary(): ChildActivitySummary | undefined {
			if (editedFiles.size === 0 && passedCommands.length === 0) return undefined;
			return {
				editedFiles: Array.from(editedFiles, ([filePath, info]) => ({
					path: filePath,
					changedLines: info.changedLines,
					lastEditAt: info.lastEditAt,
				})),
				passedCommands: [...passedCommands],
				...(lastEditAt !== undefined ? { lastEditAt } : {}),
			};
		},
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractTextFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!isRecord(block)) continue;
		if (block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.join("");
}

function toUsageNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function parseRpcUsage(raw: unknown, turns: number): RunUsage | undefined {
	if (!isRecord(raw)) return undefined;
	const costObj = isRecord(raw.cost) ? raw.cost : undefined;
	const cost = costObj ? toUsageNumber(costObj.total) : toUsageNumber(raw.cost);
	return {
		input: toUsageNumber(raw.input),
		output: toUsageNumber(raw.output),
		cacheRead: toUsageNumber(raw.cacheRead),
		cacheWrite: toUsageNumber(raw.cacheWrite),
		totalTokens: toUsageNumber(raw.totalTokens),
		cost,
		turns,
	};
}

function extractToolScope(args: unknown): string | undefined {
	if (!isRecord(args)) return undefined;
	for (const key of ["path", "command", "query", "pattern"]) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) {
			return value.trim().slice(0, 120);
		}
	}
	return undefined;
}

export function startRpcWorker(options: RpcSupervisorOptions): RpcWorkerHandle {
	const spawnFn = options.spawnRpc ?? defaultSpawnRpc;
	const streamPath = path.join(options.runDir, STREAM_FILE_NAME);
	const child = spawnFn({
		command: options.command,
		args: options.args,
		cwd: options.cwd,
		env: options.env,
	});

	let reqSeq = 0;
	let streamSeq = 0;
	let alive = true;
	let settled = false;
	let cancelled = false;
	let interruptPending = false;
	let turns = 0;
	let wrapUpSteerSent = false;
	let maxTurnsExceeded = false;
	let phase: SubagentActivityPhase = "starting";
	let activeToolName: string | undefined;
	let activeScope: string | undefined;
	let completedUsage: RunUsage | undefined;
	let latestUsage: RunUsage | undefined;
	let sessionFile: string | undefined;
	let sessionId: string | undefined;
	let lastAssistant: Record<string, unknown> | undefined;
	let lastAgentError: string | undefined;
	let stderrTail = "";
	const activityTracker = createChildActivityTracker();
	const pendingCommands = new Map<
		string,
		{ resolve: (res: RpcResponse) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
	>();
	let pendingStreamLines: string[] = [];
	let streamDrainPromise: Promise<void> | null = null;
	let uiRequestChain: Promise<void> = Promise.resolve();
	let killGraceTimer: NodeJS.Timeout | undefined;

	const scheduleStreamDrain = (): Promise<void> => {
		if (!streamDrainPromise) {
			streamDrainPromise = (async () => {
				try {
					while (pendingStreamLines.length > 0) {
						const batch = pendingStreamLines.join("");
						pendingStreamLines = [];
						await appendFile(streamPath, batch, "utf8").catch(() => undefined);
					}
				} finally {
					streamDrainPromise = null;
					if (pendingStreamLines.length > 0) {
						void scheduleStreamDrain();
					}
				}
			})();
		}
		return streamDrainPromise;
	};

	const flushStreamWrites = async (): Promise<void> => {
		while (pendingStreamLines.length > 0 || streamDrainPromise !== null) {
			await scheduleStreamDrain();
		}
	};

	const appendStreamRecord = (record: Record<string, unknown>): void => {
		const ts = Date.now();
		const seq = ++streamSeq;
		const stamped = { ts, seq, ...record };
		options.onStreamEvent?.({ runId: options.runId, ts, seq, record: stamped });
		pendingStreamLines.push(`${JSON.stringify(stamped)}\n`);
		void scheduleStreamDrain();
	};

	const buildActivitySummary = (): ChildActivitySummary | undefined => activityTracker.getSummary();

	const currentSnapshot = (): RpcLiveSnapshot => ({
		turns,
		phase,
		...(activeToolName ? { toolName: activeToolName } : {}),
		...(activeScope ? { scope: activeScope } : {}),
		...(latestUsage ? { usage: { ...latestUsage } } : {}),
		...(buildActivitySummary() ? { activitySummary: buildActivitySummary() } : {}),
		...(sessionFile ? { sessionFile } : {}),
		...(sessionId ? { sessionId } : {}),
	});

	const notifySnapshot = (): void => {
		void Promise.resolve(options.onSnapshot?.(currentSnapshot())).catch(() => undefined);
	};

	const writeStdin = (payload: Record<string, unknown>): boolean => {
		if (!alive || !child.stdin || (child.stdin as { destroyed?: boolean }).destroyed) return false;
		try {
			child.stdin.write(`${JSON.stringify(payload)}\n`);
			return true;
		} catch {
			return false;
		}
	};

	const sendCommand = (cmd: Record<string, unknown>, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<RpcResponse> => {
		const id = `rpc-${++reqSeq}`;
		return new Promise<RpcResponse>((resolve, reject) => {
			const timer = setTimeout(() => {
				pendingCommands.delete(id);
				reject(new Error(`RPC command ${String(cmd.type)} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			timer.unref?.();
			pendingCommands.set(id, { resolve, reject, timer });
			if (!writeStdin({ id, ...cmd })) {
				clearTimeout(timer);
				pendingCommands.delete(id);
				reject(new Error(`RPC child stdin is closed for command ${String(cmd.type)}`));
			}
		});
	};

	const closeAndTerminate = (): void => {
		try {
			child.stdin?.end();
		} catch {
			// ignore
		}
		if (!alive) return;
		try {
			child.kill("SIGTERM");
		} catch {
			// ignore
		}
		if (!killGraceTimer) {
			const graceMs = options.terminateGraceMs ?? DEFAULT_TERMINATE_GRACE_MS;
			killGraceTimer = setTimeout(() => {
				killGraceTimer = undefined;
				if (!alive) return;
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}, graceMs);
			killGraceTimer.unref?.();
		}
	};

	const handleUiRequest = async (record: Record<string, unknown>): Promise<void> => {
		const id = typeof record.id === "string" ? record.id : "";
		const method = typeof record.method === "string" ? record.method : "";
		if (!method) return;

		const ctx = options.getCtx?.();
		const hasUI = Boolean(ctx?.hasUI && ctx.ui) && !cancelled && !(options.isShuttingDown?.() ?? false);

		// Fire-and-forget UI methods never expect extension_ui_response
		if (method === "notify") {
			if (hasUI && typeof ctx?.ui?.notify === "function") {
				const msg = typeof record.message === "string" ? record.message : "";
				const notifyType =
					record.notifyType === "warning" || record.notifyType === "error" || record.notifyType === "info"
						? record.notifyType
						: "info";
				ctx.ui.notify(msg, notifyType);
			}
			return;
		}
		if (method === "setStatus" || method === "setWidget" || method === "setTitle" || method === "set_editor_text") {
			return;
		}

		if (!id) return;

		// Fail closed when headless or shutting down / cancelled
		if (!hasUI || !ctx?.ui) {
			if (method === "confirm") {
				writeStdin({ type: "extension_ui_response", id, confirmed: false });
			} else {
				writeStdin({ type: "extension_ui_response", id, cancelled: true });
			}
			return;
		}

		const title = typeof record.title === "string" ? record.title : undefined;
		const timeout = typeof record.timeout === "number" && Number.isFinite(record.timeout) ? record.timeout : undefined;
		const dialogOpts = timeout !== undefined ? { timeout } : undefined;

		await Promise.resolve(
			options.uiHooks?.onWorkerUiPromptStart?.({ runId: options.runId, requestId: id, method, title }),
		).catch(() => undefined);

		let responsePayload: Record<string, unknown> =
			method === "confirm"
				? { type: "extension_ui_response", id, confirmed: false }
				: { type: "extension_ui_response", id, cancelled: true };

		try {
			if (method === "confirm") {
				const message = typeof record.message === "string" ? record.message : "";
				const confirmed = await ctx.ui.confirm(title ?? "Confirm", message, dialogOpts);
				responsePayload = { type: "extension_ui_response", id, confirmed: Boolean(confirmed) };
			} else if (method === "select") {
				const opts = Array.isArray(record.options)
					? record.options.filter((o): o is string => typeof o === "string")
					: [];
				const selected = await ctx.ui.select(title ?? "Select", opts, dialogOpts);
				if (typeof selected === "string") {
					responsePayload = { type: "extension_ui_response", id, value: selected };
				}
			} else if (method === "input") {
				const placeholder = typeof record.placeholder === "string" ? record.placeholder : undefined;
				const value = await ctx.ui.input(title ?? "Input", placeholder, dialogOpts);
				if (typeof value === "string") {
					responsePayload = { type: "extension_ui_response", id, value };
				}
			} else if (method === "editor") {
				const prefill = typeof record.prefill === "string" ? record.prefill : undefined;
				const value = await ctx.ui.editor(title ?? "Edit", prefill);
				if (typeof value === "string") {
					responsePayload = { type: "extension_ui_response", id, value };
				}
			}
		} catch {
			// Fail closed with default responsePayload
		} finally {
			await Promise.resolve(
				options.uiHooks?.onWorkerUiPromptEnd?.({ runId: options.runId, requestId: id, method }),
			).catch(() => undefined);
			writeStdin(responsePayload);
		}
	};

	const enqueueUiRequest = (record: Record<string, unknown>): void => {
		const method = typeof record.method === "string" ? record.method : "";
		if (
			method === "notify" ||
			method === "setStatus" ||
			method === "setWidget" ||
			method === "setTitle" ||
			method === "set_editor_text"
		) {
			void handleUiRequest(record);
			return;
		}
		uiRequestChain = uiRequestChain.then(() => handleUiRequest(record)).catch(() => undefined);
	};

	const handleRecord = (record: Record<string, unknown>): void => {
		const type = typeof record.type === "string" ? record.type : "";
		appendStreamRecord(record);

		if (type === "response") {
			const id = typeof record.id === "string" ? record.id : undefined;
			if (id && pendingCommands.has(id)) {
				const pending = pendingCommands.get(id)!;
				pendingCommands.delete(id);
				clearTimeout(pending.timer);
				pending.resolve(record as unknown as RpcResponse);
			}
			return;
		}

		if (type === "extension_ui_request") {
			enqueueUiRequest(record);
			return;
		}

		if (type === "agent_start") {
			phase = "active";
			notifySnapshot();
			return;
		}

		if (type === "turn_start") {
			turns += 1;
			phase = "active";
			activeToolName = undefined;
			activeScope = undefined;
			notifySnapshot();
			const maxTurns = options.maxTurns;
			if (typeof maxTurns === "number" && Number.isInteger(maxTurns) && maxTurns >= 1) {
				if (maxTurns >= 4 && !wrapUpSteerSent && turns === maxTurns - 3) {
					wrapUpSteerSent = true;
					void sendCommand({
						type: "steer",
						message: `Turn budget warning: only 3 turns remain before the maxTurns ceiling (${maxTurns}). Wrap up exploration, run final verification, and emit your subagent-report now.`,
					}).catch(() => undefined);
				} else if (turns > maxTurns && !maxTurnsExceeded) {
					maxTurnsExceeded = true;
					void sendCommand({ type: "abort" }, 1_000).catch(() => undefined);
				}
			}
			return;
		}

		if (type === "turn_end") {
			const maxTurns = options.maxTurns;
			if (
				typeof maxTurns === "number" &&
				Number.isInteger(maxTurns) &&
				maxTurns >= 1 &&
				turns >= maxTurns &&
				!maxTurnsExceeded &&
				!settled &&
				!cancelled
			) {
				const toolResults = Array.isArray(record.toolResults) ? record.toolResults : [];
				const msg = isRecord(record.message) ? record.message : undefined;
				const stopReason = typeof msg?.stopReason === "string" ? msg.stopReason : undefined;
				if (toolResults.length > 0 || stopReason === "toolUse") {
					maxTurnsExceeded = true;
					void sendCommand({ type: "abort" }, 1_000).catch(() => undefined);
				}
			}
			return;
		}

		if (type === "message_update") {
			const parsedUsage = parseRpcUsage(record.usage, turns);
			if (parsedUsage) latestUsage = addUsage(completedUsage, parsedUsage, turns);
			notifySnapshot();
			return;
		}

		if (type === "message_end") {
			const message = isRecord(record.message) ? record.message : undefined;
			if (message && message.role === "assistant") {
				lastAssistant = message;
				const parsedUsage = parseRpcUsage(message.usage, turns);
				if (parsedUsage) {
					completedUsage = addUsage(completedUsage, parsedUsage, turns);
					latestUsage = { ...completedUsage };
				}
			}
			notifySnapshot();
			return;
		}

		if (type === "tool_execution_start") {
			phase = "active";
			activeToolName = typeof record.toolName === "string" ? record.toolName : undefined;
			activeScope = extractToolScope(record.args);
			activityTracker.onStart({
				toolCallId: record.toolCallId,
				toolName: record.toolName,
				args: record.args,
			});
			notifySnapshot();
			return;
		}

		if (type === "tool_execution_end") {
			activityTracker.onEnd({
				toolCallId: record.toolCallId,
				toolName: record.toolName,
				isError: record.isError,
				args: record.args,
			});
			phase = "active";
			activeToolName = undefined;
			activeScope = undefined;
			notifySnapshot();
			return;
		}

		if (type === "agent_end") {
			const willRetry = Boolean(record.willRetry);
			if (!willRetry && Array.isArray(record.messages)) {
				for (let i = record.messages.length - 1; i >= 0; i--) {
					const m = record.messages[i];
					if (isRecord(m) && m.role === "assistant") {
						lastAssistant = m;
						if (m.stopReason === "error" && typeof m.errorMessage === "string") {
							lastAgentError = m.errorMessage;
						}
						break;
					}
				}
			}
			return;
		}

		if (type === "agent_settled") {
			if (cancelled || settled) return;
			const aborted = Boolean(record.aborted);
			if (interruptPending) {
				interruptPending = false;
				phase = "waiting";
				activeToolName = undefined;
				activeScope = undefined;
				const stopReason = typeof lastAssistant?.stopReason === "string" ? lastAssistant.stopReason : undefined;
				lastAssistant = undefined;
				lastAgentError = undefined;
				notifySnapshot();
				void flushStreamWrites().then(() =>
					options.onInterrupted?.({
						stopReason,
						usage: latestUsage,
						activitySummary: buildActivitySummary(),
					}),
				);
				return;
			}

			settled = true;
			phase = "done";
			activeToolName = undefined;
			activeScope = undefined;
			const stopReason = typeof lastAssistant?.stopReason === "string" ? lastAssistant.stopReason : undefined;
			const assistantError =
				typeof lastAssistant?.errorMessage === "string" ? lastAssistant.errorMessage : lastAgentError;
			const output = lastAssistant ? extractTextFromContent(lastAssistant.content) : "";
			const failed =
				maxTurnsExceeded ||
				aborted ||
				!lastAssistant ||
				stopReason === "error" ||
				stopReason === "aborted";
			const maxTurnsError = maxTurnsExceeded
				? `Subagent exceeded maxTurns ceiling (${options.maxTurns} turns) and was aborted.`
				: undefined;
			const payload: RpcSettledPayload = {
				status: failed ? "failed" : "completed",
				output,
				...(failed
					? {
							error:
								maxTurnsError ??
								assistantError ??
								(aborted
									? "Subagent run was aborted."
									: !lastAssistant
										? "Subagent exited without an assistant response."
										: "Subagent run failed."),
						}
					: {}),
				...(stopReason ? { stopReason } : {}),
				...(typeof lastAssistant?.provider === "string" ? { provider: lastAssistant.provider } : {}),
				...(typeof lastAssistant?.model === "string" ? { model: lastAssistant.model } : {}),
				...(latestUsage ? { usage: latestUsage } : {}),
				...(buildActivitySummary() ? { activitySummary: buildActivitySummary() } : {}),
				...(sessionFile ? { sessionFile } : {}),
			};
			void flushStreamWrites()
				.then(() => options.onSettled?.(payload))
				.finally(() => {
					closeAndTerminate();
				});
		}
	};

	// Strict LF-only JSONL framing (never Node readline, which splits on U+2028/U+2029)
	const decoder = new StringDecoder("utf8");
	let stdoutBuffer = "";
	let discardingOversizedLine = false;
	const processStdoutChunk = (text: string): void => {
		if (discardingOversizedLine) {
			const nl = text.indexOf("\n");
			if (nl === -1) return;
			discardingOversizedLine = false;
			stdoutBuffer = text.slice(nl + 1);
		} else {
			stdoutBuffer += text;
		}
		while (true) {
			const nl = stdoutBuffer.indexOf("\n");
			if (nl === -1) {
				if (stdoutBuffer.length > MAX_STDOUT_LINE_BYTES) {
					stdoutBuffer = "";
					discardingOversizedLine = true;
				}
				break;
			}
			let line = stdoutBuffer.slice(0, nl);
			stdoutBuffer = stdoutBuffer.slice(nl + 1);
			if (line.length > MAX_STDOUT_LINE_BYTES) continue;
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (!line.trim()) continue;
			try {
				const parsed = JSON.parse(line);
				if (isRecord(parsed)) handleRecord(parsed);
			} catch {
				// Ignore malformed JSONL lines gracefully
			}
		}
	};

	child.stdout?.on("data", (chunk: Buffer | string) => {
		const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
		if (text) processStdoutChunk(text);
	});
	child.stdout?.on("end", () => {
		const tail = decoder.end();
		if (tail) processStdoutChunk(tail);
		if (stdoutBuffer.trim()) processStdoutChunk("\n");
	});

	child.stderr?.on("data", (chunk: Buffer | string) => {
		const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
		stderrTail = (stderrTail + text).slice(-MAX_STDERR_BYTES);
	});

	const rejectPendingCommands = (err: Error): void => {
		for (const [id, pending] of pendingCommands.entries()) {
			clearTimeout(pending.timer);
			pending.reject(err);
			pendingCommands.delete(id);
		}
	};

	child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
		alive = false;
		if (killGraceTimer) {
			clearTimeout(killGraceTimer);
			killGraceTimer = undefined;
		}
		rejectPendingCommands(new Error(`RPC child exited (code=${code}, signal=${signal})`));
		if (!settled && !cancelled) {
			settled = true;
			void flushStreamWrites().then(() =>
				options.onUnexpectedExit?.({
					code,
					signal,
					stderrTail: stderrTail.trim(),
					usage: latestUsage,
					activitySummary: buildActivitySummary(),
				}),
			);
		}
	});

	child.on("error", (err: Error) => {
		alive = false;
		rejectPendingCommands(err);
		if (!settled && !cancelled) {
			settled = true;
			void flushStreamWrites().then(() =>
				options.onUnexpectedExit?.({
					code: null,
					signal: null,
					stderrTail: err.message,
					usage: latestUsage,
					activitySummary: buildActivitySummary(),
				}),
			);
		}
	});

	// Startup sequence: get_state (to capture sessionFile) then initial prompt
	void (async () => {
		try {
			const stateRes = await sendCommand({ type: "get_state" });
			if (stateRes.success && isRecord(stateRes.data)) {
				if (typeof stateRes.data.sessionFile === "string" && stateRes.data.sessionFile.trim()) {
					sessionFile = stateRes.data.sessionFile.trim();
				}
				if (typeof stateRes.data.sessionId === "string" && stateRes.data.sessionId.trim()) {
					sessionId = stateRes.data.sessionId.trim();
				}
				await Promise.resolve(options.onState?.({ sessionFile, sessionId }));
			}
		} catch {
			// Best-effort get_state; continue to prompt if still alive
		}
		if (!alive || settled || cancelled) return;
		try {
			const promptRes = await sendCommand({ type: "prompt", message: options.initialPrompt });
			if (!promptRes.success) {
				if (!settled && !cancelled) {
					settled = true;
					await Promise.resolve(
						options.onSettled?.({
							status: "failed",
							output: "",
							error: promptRes.error ?? "RPC prompt command rejected.",
							usage: latestUsage,
							activitySummary: buildActivitySummary(),
							sessionFile,
						}),
					);
					closeAndTerminate();
				}
			} else if (isRecord(promptRes.data) && promptRes.data.disposition === "handled") {
				if (!settled && !cancelled) {
					settled = true;
					await Promise.resolve(
						options.onSettled?.({
							status: "completed",
							output: "",
							usage: latestUsage,
							activitySummary: buildActivitySummary(),
							sessionFile,
						}),
					);
					closeAndTerminate();
				}
			}
		} catch (err) {
			if (!settled && !cancelled && alive) {
				settled = true;
				await Promise.resolve(
					options.onSettled?.({
						status: "failed",
						output: "",
						error: err instanceof Error ? err.message : String(err),
						usage: latestUsage,
						activitySummary: buildActivitySummary(),
						sessionFile,
					}),
				);
				closeAndTerminate();
			}
		}
	})();

	return {
		runId: options.runId,
		get alive() {
			return alive;
		},
		steer(message: string) {
			return sendCommand({ type: "steer", message });
		},
		followUp(message: string) {
			return sendCommand({ type: "follow_up", message });
		},
		prompt(message: string) {
			lastAssistant = undefined;
			lastAgentError = undefined;
			return sendCommand({ type: "prompt", message });
		},
		async interrupt() {
			if (!alive || settled || cancelled) return;
			interruptPending = true;
			try {
				await sendCommand({ type: "clear_queue" }).catch(() => undefined);
				const res = await sendCommand({ type: "abort" });
				if (res && res.success === false) {
					interruptPending = false;
				}
			} catch (err) {
				interruptPending = false;
				throw err;
			}
		},
		async cancel() {
			cancelled = true;
			settled = true;
			await sendCommand({ type: "abort" }, 1_000).catch(() => undefined);
			closeAndTerminate();
		},
		getSnapshot: currentSnapshot,
	};
}
