import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
	DELEGATION_CONFIG_ENV,
	DELEGATION_ENV,
	DELEGATION_SECTION,
	RECORD_REVIEW_TOOL,
} from "../../orchestrator/delegation.ts";
import {
	DELEGATION_STATUS_MESSAGE_TYPE,
	DELEGATION_TURN_MESSAGE_TYPE,
	DELEGATION_WRITE_ENTRY,
} from "../../orchestrator/delegation-runtime.ts";
import { ORCHESTRATION_EVENTS } from "../../orchestrator/events.ts";
import { GATE_ENTRY_TYPE, GATE_OVERRIDE_TOOL, type GateVerdict } from "../../orchestrator/gate.ts";
import orchestratorExtension from "../../orchestrator/index.ts";
import { createFakeHost, type FakeHost } from "./fake-pi.ts";
import { withEnv } from "./helpers.ts";

async function withIsolatedRuntimeEnv<T>(fn: (cwd: string) => Promise<T>): Promise<T> {
	const root = await mkdtemp(path.join(tmpdir(), "orchestrator-delegation-runtime-"));
	try {
		return await withEnv(
			{
				PI_CODING_AGENT_DIR: path.join(root, ".test-agent-dir"),
				[DELEGATION_CONFIG_ENV]: undefined,
				[DELEGATION_ENV]: undefined,
			},
			() => fn(root),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

/** Pin the pre-R1 hard-deny-on-first-offense behavior for tests whose subject
 *  is not the soft-first path (steer counting, write-tool hiding, parking): they
 *  keep exercising the deny branch exactly as before. */
async function pinHardFirstOffense(cwd: string): Promise<void> {
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await writeFile(
		path.join(cwd, ".pi", "orchestrator.json"),
		JSON.stringify({ version: 1, delegation: { softFirstOffense: false } }),
	);
}

async function startRuntimeHost(
	cwd: string,
	options: {
		role?: "parent" | "worker";
		trusted?: boolean;
		activeTools?: string[];
		branch?: Record<string, unknown>[];
		modelRegistry?: Record<string, unknown>;
	} = {},
): Promise<FakeHost> {
	const branch = options.branch ?? [];
	const host = createFakeHost({
		sessionId: "delegation-runtime-test",
		cwd,
		trusted: options.trusted ?? true,
		model: { provider: "dbx-claude", id: "model_service.models.1adp-opus-5-5" },
		modelRegistry: options.modelRegistry,
		branch,
	});
	if (options.activeTools) {
		let currentActive = [...options.activeTools];
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};
		api.getActiveTools = () => [...currentActive];
		api.setActiveTools = (names: string[]) => {
			currentActive = [...names];
		};
	}
	const origAppend = host.pi.appendEntry.bind(host.pi);
	host.pi.appendEntry = (customType: string, data?: unknown) => {
		origAppend(customType, data);
		branch.push({ type: "custom", id: `e-${branch.length}`, customType, data });
	};
	orchestratorExtension(host.pi, { role: options.role ?? "parent" });
	await host.fire("session_start", {});
	return host;
}

type BeforeAgentStartReturn =
	| {
			message?: { customType?: string; content?: string; display?: boolean };
			systemPrompt?: string;
	  }
	| undefined;

async function startPrompt(
	host: FakeHost,
	prompt: string,
	sections: Record<string, string> = {},
): Promise<BeforeAgentStartReturn> {
	const res = (await host.fire("before_agent_start", {
		type: "before_agent_start",
		messageType: "user",
		prompt,
		systemPrompt: "base system prompt",
		systemPromptOptions: { sections },
	})) as BeforeAgentStartReturn;
	await host.fire("turn_start", { turnIndex: 0 });
	return res;
}

async function fireBoundary(
	host: FakeHost,
	baseEvent: Record<string, unknown> = { entries: [], continue: false, outcome: "completed" },
): Promise<{ entries: unknown[]; continue: boolean }> {
	const handlers = host.handlers.get("agent_before_settle") ?? [];
	let entries: unknown[] = Array.isArray(baseEvent.entries) ? [...baseEvent.entries] : [];
	let shouldContinue = Boolean(baseEvent.continue);
	for (const handler of handlers) {
		const res = (await handler({ ...baseEvent, entries, continue: shouldContinue }, host.ctx)) as
			| { entries?: unknown[]; continue?: boolean }
			| undefined;
		if (res?.entries !== undefined) entries = res.entries;
		if (res?.continue !== undefined) shouldContinue = res.continue;
	}
	return { entries, continue: shouldContinue };
}

function nestedCall(
	parentToolCallId: string,
	index: number,
	toolName: string,
	input: Record<string, unknown>,
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		toolName,
		toolCallId: `${parentToolCallId}/${index}`,
		parentToolCallId,
		input,
		...extra,
	};
}

// --- RB-7: Nested codemode hook parity -------------------------------------

test("RB-7: nested codemode read records viewedFiles for subsequent nested and direct edits, and failed nested read does not", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
		await startPrompt(host, "Fix one bug in src/app.ts");

		// Failed nested read must NOT mark file as viewed
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-1", 1, "read", { path: "src/missing.ts" })),
			undefined,
		);
		await host.fire(
			"tool_result",
			nestedCall("cm-1", 1, "read", { path: "src/missing.ts" }, { isError: true, content: [] }),
		);
		const unreadNestedEdit = await host.fire(
			"tool_call",
			nestedCall("cm-1", 2, "edit", { path: "src/missing.ts", oldText: "a", newText: "b" }),
		);
		assert.equal(unreadNestedEdit, undefined, "first unread edit is soft-allowed with a warning (R1)");
		assert.ok(host.notifications.some((n) => n.type === "warning" && /unread/i.test(n.message)));
		const unreadNestedEdit2 = (await host.fire(
			"tool_call",
			nestedCall("cm-1", 3, "edit", { path: "src/missing2.ts", oldText: "a", newText: "b" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(unreadNestedEdit2?.block, true, "second unread edit in the turn hard-denies");
		assert.match(unreadNestedEdit2?.reason ?? "", /unread/i);

		// Successful nested read records viewedFiles -> subsequent nested edit succeeds
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-2", 1, "read", { path: "src/app.ts" })),
			undefined,
		);
		await host.fire(
			"tool_result",
			nestedCall("cm-2", 1, "read", { path: "src/app.ts" }, { isError: false, content: [] }),
		);
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-2", 2, "edit", { path: "src/app.ts", oldText: "a", newText: "b" })),
			undefined,
		);
		await host.fire(
			"tool_result",
			nestedCall("cm-2", 2, "edit", { path: "src/app.ts", oldText: "a", newText: "b" }, { isError: false, content: [] }),
		);

		// Direct edit on the same nested-read file also sees viewedFiles and edits the same 1 file
		assert.equal(
			await host.fire("tool_call", {
				toolName: "edit",
				toolCallId: "direct-1",
				input: { path: path.join(cwd, "src/app.ts"), oldText: "b", newText: "c" },
			}),
			undefined,
		);
	});
});

test("RB-7: nested codemode discovery tools decrement shared per-turn discovery budget and deny once exhausted", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
		// Security turn mode -> discovery budget = 2
		await startPrompt(host, "Audit auth for security vulnerabilities");

		assert.equal(await host.fire("tool_call", nestedCall("cm-d1", 1, "read", { path: "a.ts" })), undefined);
		assert.equal(await host.fire("tool_call", nestedCall("cm-d1", 2, "grep", { pattern: "secret" })), undefined);

		// First overflow in the turn is soft-allowed with a warning (R1); every
		// further overflow hard-denies — nested calls share the top-level state.
		const firstOverflow = await host.fire("tool_call", nestedCall("cm-d1", 3, "find", { pattern: "*.ts" }));
		assert.equal(firstOverflow, undefined, "first over-budget nested call warns + proceeds (R1)");
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /Discovery budget exceeded/i.test(n.message)),
		);
		for (const [idx, [toolName, input]] of (
			[
				["ls", { path: "." }],
				["read", { path: "b.ts" }],
			] as const
		).entries()) {
			const denied = (await host.fire(
				"tool_call",
				nestedCall("cm-d1", idx + 4, toolName, input),
			)) as { block?: boolean; reason?: string } | undefined;
			assert.equal(denied?.block, true, `expected nested ${toolName} to be blocked after budget exhausted`);
			assert.match(denied?.reason ?? "", /Discovery budget exceeded/i);
		}

		// Direct discovery call in the same turn is also blocked
		const directDenied = (await host.fire("tool_call", {
			toolName: "grep",
			input: { pattern: "token" },
		})) as { block?: boolean } | undefined;
		assert.equal(directDenied?.block, true);
	});
});

test("RB-7: nested codemode write, over-cap edit, second-file edit, bash allowlist, and commit/PR gates match top-level guards", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
		await startPrompt(host, "Implement a fix");

		// Read two files via nested calls
		assert.equal(await host.fire("tool_call", nestedCall("cm-w", 1, "read", { path: "src/one.ts" })), undefined);
		await host.fire("tool_result", nestedCall("cm-w", 1, "read", { path: "src/one.ts" }, { isError: false, content: [] }));
		assert.equal(await host.fire("tool_call", nestedCall("cm-w", 2, "read", { path: "src/two.ts" })), undefined);
		await host.fire("tool_result", nestedCall("cm-w", 2, "read", { path: "src/two.ts" }, { isError: false, content: [] }));

		// Nested write: first offense soft-warns + proceeds (R1), second hard-denies
		const nestedWrite = await host.fire(
			"tool_call",
			nestedCall("cm-w", 3, "write", { path: "src/new.ts", content: "export const x = 1;\n" }),
		);
		assert.equal(nestedWrite, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /cannot invoke `write`/.test(n.message) && /coder/.test(n.message)));
		const nestedWrite2 = (await host.fire(
			"tool_call",
			nestedCall("cm-w", 4, "write", { path: "src/new2.ts", content: "export const y = 2;\n" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(nestedWrite2?.block, true);
		assert.match(nestedWrite2?.reason ?? "", /coder/);

		// Nested over-cap edit (>20 lines) is exercised LAST in this turn: F1
		// (ticket 08) makes maxEditLines a per-turn total, so once the warned
		// 21-line edit lands, every further edit would hard-deny.
		// Surgical nested edit on src/one.ts allowed and marks tests required on tool_result
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-w", 7, "edit", { path: "src/one.ts", oldText: "a", newText: "b" })),
			undefined,
		);
		await host.fire(
			"tool_result",
			nestedCall("cm-w", 7, "edit", { path: "src/one.ts", oldText: "a", newText: "b" }, { isError: false, content: [] }),
		);

		// Second-file nested edit: file-cap first offense soft-warns + proceeds, a third file hard-denies
		const secondNestedEdit = await host.fire(
			"tool_call",
			nestedCall("cm-w", 8, "edit", { path: "src/two.ts", oldText: "x", newText: "y" }),
		);
		assert.equal(secondNestedEdit, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /at most 2 file/i.test(n.message)));
		assert.equal(await host.fire("tool_call", nestedCall("cm-w", 9, "read", { path: "src/three.ts" })), undefined);
		await host.fire(
			"tool_result",
			nestedCall("cm-w", 9, "read", { path: "src/three.ts" }, { isError: false, content: [] }),
		);
		const thirdNestedEdit = (await host.fire(
			"tool_call",
			nestedCall("cm-w", 10, "edit", { path: "src/three.ts", oldText: "x", newText: "y" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(thirdNestedEdit?.block, true);
		assert.match(thirdNestedEdit?.reason ?? "", /at most 2 file/i);

		// Nested over-cap edit (>20 lines): first soft-warns + proceeds, second hard-denies
		const bigOld = Array.from({ length: 21 }, (_, i) => `old ${i}`).join("\n");
		const bigNew = Array.from({ length: 21 }, (_, i) => `new ${i}`).join("\n");
		const bigNestedEdit = await host.fire(
			"tool_call",
			nestedCall("cm-w", 5, "edit", { path: "src/one.ts", oldText: bigOld, newText: bigNew }),
		);
		assert.equal(bigNestedEdit, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /cap: 20/.test(n.message)));
		const bigNestedEdit2 = (await host.fire(
			"tool_call",
			nestedCall("cm-w", 6, "edit", { path: "src/two.ts", oldText: bigOld, newText: bigNew }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(bigNestedEdit2?.block, true);
		assert.match(bigNestedEdit2?.reason ?? "", /cap: 20/);

		// Nested read-only bash allowed; nested mutating/test bash blocked
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-w", 11, "bash", { command: "git status --porcelain" })),
			undefined,
		);
		const deniedBash = (await host.fire(
			"tool_call",
			nestedCall("cm-w", 12, "bash", { command: "npm test" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(deniedBash?.block, true);
		assert.match(deniedBash?.reason ?? "", /coder/);

		// Nested git commit / push / gh pr create / gh pr merge all blocked while tests gate pending
		for (const [idx, cmd] of [
			"git commit -m 'fix'",
			"git push origin feat",
			"gh pr create --fill",
			"gh pr merge 12 --squash",
		].entries()) {
			const gated = (await host.fire(
				"tool_call",
				nestedCall("cm-w", 13 + idx, "bash", { command: cmd }),
			)) as { block?: boolean; reason?: string } | undefined;
			assert.equal(gated?.block, true, `expected nested "${cmd}" to be gated`);
			assert.match(gated?.reason ?? "", /tests/i);
		}
	});
});

test("RB-7: nested codemode subagent enforces mandatory role/fork gating and applies role routing patches in-place", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, {
			activeTools: ["codemode"],
			modelRegistry: {
				getProviderAuthStatus: () => ({ configured: true }),
			},
		});
		await startPrompt(host, "Investigate and implement fix");

		// Nested subagent missing role is blocked
		const missingRole = (await host.fire(
			"tool_call",
			nestedCall("cm-s", 1, "subagent", { task: "find files" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(missingRole?.block, true);
		assert.match(missingRole?.reason ?? "", /role/i);

		// Nested subagent with handoff: "fork" is blocked
		const forkBlocked = (await host.fire(
			"tool_call",
			nestedCall("cm-s", 2, "subagent", { role: "explore", task: "search", handoff: "fork" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(forkBlocked?.block, true);
		assert.match(forkBlocked?.reason ?? "", /fork/i);

		// Nested subagent with role: "explore" patches provider/model/thinking/tools in-place
		const exploreInput: Record<string, unknown> = { role: "explore", task: "search routes" };
		assert.equal(await host.fire("tool_call", nestedCall("cm-s", 3, "subagent", exploreInput)), undefined);
		assert.equal(exploreInput.provider, "dbx");
		assert.equal(exploreInput.model, "model_service.models.1adp-deepseek-4-1-flash");
		assert.equal(exploreInput.thinking, "medium");
		assert.deepEqual(exploreInput.tools, ["read", "grep", "find", "ls", "bash"]);

		// Nested fan-out tasks[] patches each step in-place
		const fanoutInput: Record<string, unknown> = {
			tasks: [
				{ id: "r1", role: "research", task: "read docs" },
				{ id: "c1", role: "coder", task: "implement", dependsOn: ["r1"] },
			],
		};
		assert.equal(await host.fire("tool_call", nestedCall("cm-s", 4, "subagent", fanoutInput)), undefined);
		const steps = fanoutInput.tasks as Record<string, unknown>[];
		assert.equal(steps[0]?.provider, "dbx");
		assert.equal(steps[0]?.model, "model_service.models.1adp-deepseek-4-1-flash");
		assert.equal(steps[0]?.thinking, "low");
		assert.equal(steps[1]?.provider, "dbx");
		assert.equal(steps[1]?.model, "model_service.models.1adp-gemini-4-hydrogen");
		assert.equal(steps[1]?.thinking, "high");
	});
});

test("RB-7: orchestrator_override stays registered with exposure='codemode' under codemode.mode='only' and bypasses nested commit gate", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		// codemode.mode = "only" keeps only codemode (or codemode + tool_search) in activeTools
		const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
		const overrideTool = host.tools.get(GATE_OVERRIDE_TOOL);
		assert.ok(overrideTool, "orchestrator_override must be registered in enforce mode");
		assert.equal(overrideTool.exposure, "codemode");

		// Also verify tool_search + codemode active set preserves codemode exposure
		const hostWithSearch = await startRuntimeHost(cwd, { activeTools: ["codemode", "tool_search"] });
		assert.equal(hostWithSearch.tools.get(GATE_OVERRIDE_TOOL)?.exposure, "codemode");

		await startPrompt(host, "Fix one line");
		await host.fire("tool_call", nestedCall("cm-o", 1, "read", { path: "src/a.ts" }));
		await host.fire("tool_result", nestedCall("cm-o", 1, "read", { path: "src/a.ts" }, { isError: false, content: [] }));
		await host.fire("tool_call", nestedCall("cm-o", 2, "edit", { path: "src/a.ts", oldText: "a", newText: "b" }));
		await host.fire(
			"tool_result",
			nestedCall("cm-o", 2, "edit", { path: "src/a.ts", oldText: "a", newText: "b" }, { isError: false, content: [] }),
		);

		// Calling orchestrator_override (as codemode script would) allows one nested git commit
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "override nested commit gate" });
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-o", 3, "bash", { command: "git commit -m 'wip'" })),
			undefined,
		);
	});
});

// --- RB-8: Validated steer-unlock parity -----------------------------------

test("RB-8: bogus or unknown run IDs never increment steer-unlock across interrupt, resume, or answer", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd);
		await startPrompt(host, "Implement feature");

		// Steering unknown/bogus run IDs multiple times must NOT unlock parent writes
		await host.fire("tool_call", { toolName: "subagent_interrupt", toolCallId: "t1", input: { id: "bogus-1" } });
		await host.fire("tool_call", {
			toolName: "subagent_resume",
			toolCallId: "t2",
			input: { id: "bogus-1", message: "try again" },
		});
		await host.fire("tool_call", {
			toolName: "subagent_answer",
			toolCallId: "t3",
			input: { id: "bogus-req", answer: "yes" },
		});
		await host.fire("tool_result", {
			toolName: "subagent_answer",
			toolCallId: "t3",
			input: { id: "bogus-req", answer: "yes" },
			isError: true,
			content: [{ type: "text", text: "No subagent question with id bogus-req" }],
		});
		await host.fire("tool_call", {
			toolName: "subagent_answer",
			toolCallId: "t4",
			input: { id: "bogus-1", answer: "again" },
		});
		await host.fire("tool_result", {
			toolName: "subagent_answer",
			toolCallId: "t4",
			input: { id: "bogus-1", answer: "again" },
			isError: true,
			content: [{ type: "text", text: "No subagent question with id bogus-1" }],
		});

		const writeStillBlocked = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const x = 1;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(writeStillBlocked?.block, true);
		assert.equal(host.notifications.some((n) => /unlocked/i.test(n.message)), false);
	});
});

test("RB-8: subagent_resume counts alongside interrupt for known runs, respects lineage, and resets next prompt", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
		await startPrompt(host, "Implement feature");

		// Register known root run via runStarted
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "run-root",
			status: "running",
			at: Date.now(),
		});

		// 1st steer: nested subagent_resume on root run
		await host.fire(
			"tool_call",
			nestedCall("cm-st", 2, "subagent_resume", { id: "run-root", task: "Continue" }),
		);

		// Still locked after 1 valid steer
		const blockedAfterOne = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const x = 1;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(blockedAfterOne?.block, true);

		// Child resumed run shares root lineage
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "run-child",
			status: "running",
			resumeOf: "run-root",
			at: Date.now(),
		});

		// 2nd steer on resumed child (nested subagent_interrupt) unlocks parent edits!
		await host.fire("tool_call", nestedCall("cm-st", 3, "subagent_interrupt", { id: "run-child" }));
		assert.ok(host.notifications.some((n) => /unlocked/i.test(n.message)));

		// Persists across assistant turn_start roundtrips
		await host.fire("turn_start", { turnIndex: 1 });
		assert.equal(
			await host.fire("tool_call", {
				toolName: "write",
				input: { path: "src/new.ts", content: "export const x = 1;\n" },
			}),
			undefined,
		);

		// Resets on next user prompt
		await startPrompt(host, "Next task");
		const relocked = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/another.ts", content: "export const y = 2;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(relocked?.block, true);
	});
});

test("RB-8: runsSnapshot seeds known runs for steer-unlock with two steers", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		// Simulate reload snapshot before prompt
		host.pi.events.emit(ORCHESTRATION_EVENTS.runsSnapshot, {
			runs: [{ runId: "reloaded-run", status: "running" }],
			at: Date.now(),
		});
		await startPrompt(host, "Continue task");

		await host.fire("tool_call", {
			toolName: "subagent_resume",
			toolCallId: "a1",
			input: { id: "reloaded-run", task: "Proceed" },
		});
		await host.fire("tool_call", {
			toolName: "subagent_interrupt",
			toolCallId: "a2",
			input: { id: "reloaded-run" },
		});

		assert.equal(
			await host.fire("tool_call", {
				toolName: "write",
				input: { path: "src/unlocked.ts", content: "export const ok = true;\n" },
			}),
			undefined,
		);
	});
});

// --- RB-8: Live-subagent settlement coordination ---------------------------

test("RB-8: explicit waitForSubagents: false settlement with live workers blocks with subagent_wait guidance in enforce mode and notifies in warn/!direct", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		// Ticket 05 (R4) made parking the default, so this test pins the OLD
		// behavior by spelling `waitForSubagents: false` out explicitly.
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, block: { waitForSubagents: false } }),
		);
		const host = await startRuntimeHost(cwd);
		await startPrompt(host, "Delegate implementation");

		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-worker-1",
			status: "running",
			at: Date.now(),
		});

		// Enforce mode must NOT silently drop live worker on settlement
		const blocked = await fireBoundary(host);
		assert.equal(blocked.continue, true);
		const gateMsg = blocked.entries.find(
			(e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate",
		) as { content?: string } | undefined;
		assert.ok(gateMsg, "expected continuation guidance entry when live worker is active");
		assert.match(gateMsg.content ?? "", /live-worker-1/);
		assert.match(gateMsg.content ?? "", /subagent_wait|subagent_status/);

		// Override skips the live-run block once
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "intentionally leave background worker running" });
		const overridden = await fireBoundary(host);
		assert.notEqual(overridden.continue, true);

		// Once live worker settles (with no pending edits), settlement succeeds cleanly
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "live-worker-1",
			status: "completed",
			role: "explore",
			finishedAt: Date.now(),
		});
		const settledClean = await fireBoundary(host);
		assert.notEqual(settledClean.continue, true);

		// Warn mode and !direct notify instead of blocking when workers are live
		await host.runCommand("delegation", "warn");
		await startPrompt(host, "Another task");
		host.notifications.length = 0;
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-worker-2",
			status: "running",
			at: Date.now(),
		});
		const warnedSettle = await fireBoundary(host);
		assert.notEqual(warnedSettle.continue, true);
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /live-worker-2/.test(n.message)),
			"warn mode must notify about live workers rather than dropping silently",
		);

		await host.runCommand("delegation", "enforce");
		await startPrompt(host, "!direct work with background run");
		host.notifications.length = 0;
		const directSettle = await fireBoundary(host);
		assert.notEqual(directSettle.continue, true);
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /live-worker-2/.test(n.message)),
			"!direct must still notify about live workers rather than dropping silently",
		);

		// Aborted outcome does not block or notify
		host.notifications.length = 0;
		const abortedSettle = await fireBoundary(host, { entries: [], continue: false, outcome: "aborted" });
		assert.notEqual(abortedSettle.continue, true);
		assert.equal(host.notifications.length, 0);
	});
});

test("R4 default: with no .pi/orchestrator.json at all, a live worker parks the settlement without spending an attempt and wakes on settle", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		// No .pi/orchestrator.json: block.waitForSubagents falls back to the
		// ticket 05 (R4) default true, so the live worker parks instead of blocking.
		const host = await startRuntimeHost(cwd);
		await startPrompt(host, "Delegate implementation");

		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-default-1",
			status: "running",
			at: Date.now(),
		});

		const boundary = await fireBoundary(host);
		assert.notEqual(boundary.continue, true, "the default park must not block the settlement");
		assert.equal(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
			false,
			"no delegation-gate continuation is emitted when parking",
		);
		const gateVerdict = boundary.entries.find(
			(e) => (e as { customType?: string }).customType === GATE_ENTRY_TYPE,
		) as { data?: GateVerdict } | undefined;
		assert.ok(gateVerdict?.data, "the orchestrator gate still records its verdict");
		assert.equal(gateVerdict.data.attempts, 0, "no gate attempt is spent");

		// The delegation settle budget (settleAttemptCap) is untouched by the park.
		await host.runCommand("delegation", "--json");
		const statusMessage = host.messages.filter((m) => m.message.customType === DELEGATION_STATUS_MESSAGE_TYPE).at(-1);
		const snapshot = JSON.parse(String(statusMessage?.message.content ?? "{}")) as {
			state?: { settleBlocksThisTurn?: number };
		};
		assert.equal(snapshot.state?.settleBlocksThisTurn, 0, "parking spends no settleAttemptCap attempt");

		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "live-default-1",
			status: "completed",
			role: "explore",
			finishedAt: Date.now(),
		});
		const wake = host.messages.find((m) => m.message.customType === "orchestrator-resume");
		assert.ok(wake, "the last live run settling must wake the parked parent");
		assert.equal(wake.options?.triggerTurn, true);
		assert.match(String(wake.message.content), /live-default-1/);
	});
});

test("RB-8: waitForSubagents parks cleanly when only delegation gates are pending and wakes when live worker settles", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { waitForSubagents: true, openTodos: false, repeatedFailure: false, loops: false },
			}),
		);
		const branch: Record<string, unknown>[] = [];
		const host = await startRuntimeHost(cwd, { branch });
		await startPrompt(host, "Implement change");

		// Parent edits file -> delegation tests gate is pending
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/app.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		// Live worker starts
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-park-1",
			status: "running",
			at: Date.now(),
		});

		// Settlement parks cleanly without spending delegation settle attempts
		const boundary = await fireBoundary(host);
		assert.notEqual(boundary.continue, true);
		assert.equal(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
			false,
		);
		const gateVerdict = boundary.entries.find(
			(e) => (e as { customType?: string }).customType === GATE_ENTRY_TYPE,
		) as { data?: GateVerdict } | undefined;
		assert.ok(gateVerdict?.data);

		// When live worker settles, the parked parent wakes to complete verification
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "live-park-1",
			status: "completed",
			role: "explore",
			finishedAt: Date.now(),
		});
		const wake = host.messages.find((m) => m.message.customType === "orchestrator-resume");
		assert.ok(wake, "parked parent must wake once live worker settles");
		assert.equal(wake.options?.triggerTurn, true);
		assert.match(String(wake.message.content), /live-park-1/);
	});
});

// --- Ticket #05 code-review regression tests -------------------------------

test("Ticket #05: failed (isError) or declined ('Not sent:') subagent_answer calls carrying a known run ID do NOT unlock parent write", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd);
		await startPrompt(host, "Implement feature");

		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "known-run-1",
			status: "running",
			at: Date.now(),
		});

		// Two erroring subagent_answer calls carrying known-run-1 in both input and details
		for (const idx of [1, 2]) {
			await host.fire("tool_call", {
				toolName: "subagent_answer",
				toolCallId: `err-${idx}`,
				input: { id: "known-run-1", runId: "known-run-1", answer: "proceed" },
			});
			await host.fire("tool_result", {
				toolName: "subagent_answer",
				toolCallId: `err-${idx}`,
				input: { id: "known-run-1", runId: "known-run-1", answer: "proceed" },
				isError: true,
				content: [{ type: "text", text: "The question passed its deadline." }],
				details: { id: "known-run-1", runId: "known-run-1" },
			});
		}

		// Two declined subagent_answer calls carrying known-run-1
		for (const idx of [1, 2]) {
			await host.fire("tool_call", {
				toolName: "subagent_answer",
				toolCallId: `declined-${idx}`,
				input: { id: "known-run-1", runId: "known-run-1", answer: "proceed" },
			});
			await host.fire("tool_result", {
				toolName: "subagent_answer",
				toolCallId: `declined-${idx}`,
				input: { id: "known-run-1", runId: "known-run-1", answer: "proceed" },
				isError: false,
				content: [{ type: "text", text: "Not sent: the human declined to confirm this answer." }],
				details: { id: "known-run-1", runId: "known-run-1" },
			});
		}

		const writeBlocked = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/still-blocked.ts", content: "export const x = 1;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(writeBlocked?.block, true);
		assert.equal(host.notifications.some((n) => /unlocked/i.test(n.message)), false);
	});
});

test("Ticket #05: waitForSubagents: true with live coder run and NO parent edits parks and wakes on settle", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { waitForSubagents: true, openTodos: false, repeatedFailure: false, loops: false },
			}),
		);
		const branch: Record<string, unknown>[] = [];
		const host = await startRuntimeHost(cwd, { branch });
		await startPrompt(host, "Delegate implementation to coder");

		// Live coder run with zero parent edits (gate.pending.length === 0)
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "coder-live-1",
			status: "running",
			at: Date.now(),
		});

		const boundary = await fireBoundary(host);
		assert.notEqual(boundary.continue, true);
		assert.equal(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
			false,
		);

		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "coder-live-1",
			status: "completed",
			role: "coder",
			finishedAt: Date.now(),
		});

		const wake = host.messages.find((m) => m.message.customType === "orchestrator-resume");
		assert.ok(wake, "parent must park and wake when live coder settles, never dropping it silently");
		assert.equal(wake.options?.triggerTurn, true);
		assert.match(String(wake.message.content), /coder-live-1/);
	});
});

test("Ticket #05: !direct and orchestrator_override suppress parking/wake when waitForSubagents: true", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { waitForSubagents: true, openTodos: false, repeatedFailure: false, loops: false },
			}),
		);
		const branch: Record<string, unknown>[] = [];
		const host = await startRuntimeHost(cwd, { branch });

		// 1. !direct suppresses parking and wake, emitting a warning instead
		await startPrompt(host, "!direct leave background worker running");
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/app.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-direct-1",
			status: "running",
			at: Date.now(),
		});

		const directBoundary = await fireBoundary(host);
		assert.notEqual(directBoundary.continue, true);
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /live-direct-1/.test(n.message)),
			"!direct must warn about live runs instead of parking silently",
		);
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "live-direct-1",
			status: "completed",
			role: "explore",
			finishedAt: Date.now(),
		});
		assert.equal(
			host.messages.some((m) => m.message.customType === "orchestrator-resume"),
			false,
			"!direct must not park or wake on runSettled",
		);

		// 2. orchestrator_override suppresses parking and wake in enforce mode
		await startPrompt(host, "Normal prompt with override");
		host.notifications.length = 0;
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-override-1",
			status: "running",
			at: Date.now(),
		});
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "intentionally settle without waiting" });

		const overrideBoundary = await fireBoundary(host);
		assert.notEqual(overrideBoundary.continue, true);
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "live-override-1",
			status: "completed",
			role: "explore",
			finishedAt: Date.now(),
		});
		assert.equal(
			host.messages.some((m) => m.message.customType === "orchestrator-resume"),
			false,
			"orchestrator_override must suppress parking and wake",
		);
	});
});

test("orchestrator_override is not double-consumed between openTodos settle gate and delegation live-run settle handler", async () => {
	for (const waitForSubagents of [true, false]) {
		await withIsolatedRuntimeEnv(async (cwd) => {
			await withEnv({ PI_TODO_PATH: undefined }, async () => {
				await mkdir(path.join(cwd, ".pi", "todos"), { recursive: true });
				await writeFile(
					path.join(cwd, ".pi", "orchestrator.json"),
					JSON.stringify({
						version: 1,
						block: { waitForSubagents, openTodos: true, repeatedFailure: false, loops: false },
					}),
				);
				await writeFile(
					path.join(cwd, ".pi", "todos", "todo-1.md"),
					`${JSON.stringify({ id: "todo-1", title: "Finish remaining task", status: "open" })}\n`,
				);

				const branch: Record<string, unknown>[] = [];
				const host = await startRuntimeHost(cwd, { branch });
				await startPrompt(host, "Settle with override despite open todo and live run");

				const runId = `live-override-todos-${waitForSubagents}`;
				host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
					runId,
					status: "running",
					at: Date.now(),
				});

				await host.callTool(GATE_OVERRIDE_TOOL, {
					reason: "intentionally settle despite open todo and live run",
				});

				const boundary = await fireBoundary(host);
				assert.notEqual(
					boundary.continue,
					true,
					`expected agent_before_settle to settle without continue: true (waitForSubagents=${waitForSubagents})`,
				);
				assert.equal(
					boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
					false,
					`expected delegation settle gate to honor consumed override (waitForSubagents=${waitForSubagents})`,
				);
				const gateVerdict = boundary.entries.find(
					(e) => (e as { customType?: string }).customType === GATE_ENTRY_TYPE,
				) as { data?: GateVerdict } | undefined;
				assert.ok(gateVerdict?.data, "expected orchestrator gate verdict");
				assert.ok(gateVerdict.data.override, "expected gate verdict to record consumed override");
				assert.equal(gateVerdict.data.decision, "report");
				assert.equal(gateVerdict.data.parked, false, "override must keep parked false");

				await host.fire("agent_settled", { aborted: false });

				// Without a second override, the next boundary must enforce again (override did not leak)
				if (!waitForSubagents) {
					const nextBoundary = await fireBoundary(host);
					assert.equal(nextBoundary.continue, true);
				}

				host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
					runId,
					status: "completed",
					role: "explore",
					finishedAt: Date.now(),
				});
				assert.equal(
					host.messages.some((m) => m.message.customType === "orchestrator-resume"),
					false,
					`settling live run must emit zero orchestrator-resume wake (waitForSubagents=${waitForSubagents})`,
				);
			});
		});
	}
});

// --- Ticket #06: Full persona, missing-sections warning, hide/restore write ---

test("Ticket 06 (RB-4): before_agent_start injects full persona in cache-stable sections.delegation, returns per-turn directive message, and emits a one-time warning when sections is unavailable", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);

		const sections: Record<string, string> = {};
		const secRes = await startPrompt(host, "Audit auth flow for XSS vulnerabilities", sections);
		assert.match(sections[DELEGATION_SECTION] ?? "", /Pragmatic Orchestrator/);
		assert.doesNotMatch(sections[DELEGATION_SECTION] ?? "", /^Mode:/m);
		assert.equal(secRes?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
		assert.equal(secRes?.message?.display, false);
		assert.match(secRes?.message?.content ?? "", /Mode: security \(direct discovery budget: 2\)\./);

		// Mode flip + !direct bypass: sections.delegation stays byte-identical while returned message carries new mode + bypass note
		const directSections: Record<string, string> = {};
		const directRes = await startPrompt(host, "!direct Implement a new helper", directSections);
		assert.equal(directSections[DELEGATION_SECTION], sections[DELEGATION_SECTION]);
		assert.equal(directRes?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
		assert.equal(directRes?.message?.display, false);
		assert.match(directRes?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);
		assert.match(directRes?.message?.content ?? "", /!direct active for this turn/);

		// mode: "off" without sections must NOT warn or consume the one-time warning, and returns no turn message
		await host.runCommand("delegation", "off");
		const offRes = await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Implement feature",
		});
		assert.equal(offRes, undefined);
		assert.equal(host.notifications.length, 0);

		// Turn back to enforce: missing systemPromptOptions emits a single warning
		await host.runCommand("delegation", "enforce");
		await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Implement feature",
		});
		const sectionWarnings = () =>
			host.notifications.filter((n) => n.type === "warning" && /sections/i.test(n.message));
		assert.equal(sectionWarnings().length, 1);

		// Turn 2 & Turn 3 with non-record / null sections do NOT repeat warning
		await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Debug why tests fail",
			systemPromptOptions: { sections: null },
		});
		await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Review the PR diff",
			systemPromptOptions: { sections: ["not-a-record"] },
		});
		assert.equal(sectionWarnings().length, 1);

		// session_start resets one-time warning flag
		await host.fire("session_start", {});
		await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Implement feature",
		});
		assert.equal(sectionWarnings().length, 2);

		// session_tree resets one-time warning flag
		await host.fire("session_tree", {});
		await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "user",
			prompt: "Implement feature",
		});
		assert.equal(sectionWarnings().length, 3);
	});
});

test("Ticket 06 (RB-4): enforce mode hides parent write via setActiveTools, restores on !direct, /delegation off/warn, and 2-steer unlock, and never adds write if absent", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit", "write"],
		});
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};

		// enforce on session_start hides write
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);

		// Defense-in-depth: tool_call write guard remains active even when hidden
		const hiddenWriteBlocked = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const a = 1;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(hiddenWriteBlocked?.block, true);

		// !direct restores write for that turn
		await startPrompt(host, "!direct create src/new.ts");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.equal(
			await host.fire("tool_call", {
				toolName: "write",
				input: { path: "src/new.ts", content: "export const a = 1;\n" },
			}),
			undefined,
		);

		// Next normal prompt hides write again
		await startPrompt(host, "Implement feature");
		assert.equal(api.getActiveTools().includes("write"), false);

		// /delegation off restores write
		await host.runCommand("delegation", "off");
		assert.equal(api.getActiveTools().includes("write"), true);

		// /delegation enforce hides write again
		await host.runCommand("delegation", "enforce");
		assert.equal(api.getActiveTools().includes("write"), false);

		// /delegation warn restores write
		await host.runCommand("delegation", "warn");
		assert.equal(api.getActiveTools().includes("write"), true);

		// /delegation enforce hides write again
		await host.runCommand("delegation", "enforce");
		assert.equal(api.getActiveTools().includes("write"), false);

		// 2-steer escalation unlock restores write mid-turn
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "steer-run-1",
			status: "running",
			at: Date.now(),
		});
		await host.fire("tool_call", { toolName: "subagent_interrupt", input: { id: "steer-run-1" } });
		assert.equal(api.getActiveTools().includes("write"), false);
		await host.fire("tool_call", { toolName: "subagent_resume", input: { id: "steer-run-1", task: "retry" } });
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.equal(
			await host.fire("tool_call", {
				toolName: "write",
				input: { path: "src/unlocked.ts", content: "export const ok = true;\n" },
			}),
			undefined,
		);

		// Next prompt resets escalationUnlocked and hides write again
		await startPrompt(host, "Another task");
		assert.equal(api.getActiveTools().includes("write"), false);
	});

	// Never inject write into a session launched without write (e.g. --tools read,grep)
	await withIsolatedRuntimeEnv(async (cwd) => {
		const setActiveCalls: string[][] = [];
		const branch: Record<string, unknown>[] = [];
		const host = createFakeHost({
			sessionId: "no-write-session",
			cwd,
			trusted: true,
			branch,
		});
		let currentActive = ["read", "grep"];
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};
		api.getActiveTools = () => [...currentActive];
		api.setActiveTools = (names: string[]) => {
			setActiveCalls.push([...names]);
			currentActive = [...names];
		};
		orchestratorExtension(host.pi, { role: "parent" });
		await host.fire("session_start", {});

		await startPrompt(host, "!direct inspect files");
		await host.runCommand("delegation", "off");
		await host.runCommand("delegation", "warn");
		await host.runCommand("delegation", "enforce");

		assert.deepEqual(currentActive, ["read", "grep"]);
		assert.equal(setActiveCalls.length, 0);
	});
});

test("Ticket 06 (RB-4 & RB-7): parent write hiding/restoration coordinates cleanly with codemode (+tool_search/+codemode and codemode.mode='only')", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit", "write", "codemode", "tool_search"],
		});
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};

		// In enforce mode, write is excluded from activeTools (so codemode cannot expose tools.write)
		// while codemode, tool_search, read, bash, edit stay active and orchestrator_override keeps codemode exposure.
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit", "codemode", "tool_search"]);
		assert.equal(host.tools.get(GATE_OVERRIDE_TOOL)?.exposure, "codemode");

		// Nested codemode write remains blocked in enforce mode
		const nestedBlocked = (await host.fire(
			"tool_call",
			nestedCall("cm-hide", 1, "write", { path: "src/new.ts", content: "export const x = 1;\n" }),
		)) as { block?: boolean } | undefined;
		assert.equal(nestedBlocked?.block, true);

		// !direct restores write so codemode can dispatch tools.write
		await startPrompt(host, "!direct write src/new.ts via codemode");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.equal(
			await host.fire(
				"tool_call",
				nestedCall("cm-hide", 2, "write", { path: "src/new.ts", content: "export const x = 1;\n" }),
			),
			undefined,
		);

		// Next normal prompt hides write again
		await startPrompt(host, "Implement next change");
		assert.equal(api.getActiveTools().includes("write"), false);

		// /delegation off restores write; session_tree resets session override and hides write again
		await host.runCommand("delegation", "off");
		assert.equal(api.getActiveTools().includes("write"), true);
		await host.fire("session_tree", {});
		assert.equal(api.getActiveTools().includes("write"), false);
	});
});

test("Ticket 06 (RB-4): custom wake turns preserve sections.delegation without resetting turn state and setActiveTools is never called redundantly", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const setActiveCalls: string[][] = [];
		let currentActive = ["read", "bash", "edit", "write"];
		const host = createFakeHost({
			sessionId: "custom-turn-and-no-churn",
			cwd,
			trusted: true,
			branch: [],
		});
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};
		api.getActiveTools = () => [...currentActive];
		api.setActiveTools = (names: string[]) => {
			setActiveCalls.push([...names]);
			currentActive = [...names];
		};
		orchestratorExtension(host.pi, { role: "parent" });
		await host.fire("session_start", {});
		assert.equal(setActiveCalls.length, 1);

		// Security turn consumes 1 of 2 discovery calls; repeated normal prompts make 0 redundant setActiveTools calls
		const secSections: Record<string, string> = {};
		await startPrompt(host, "Audit auth for security vulnerabilities", secSections);
		assert.equal(setActiveCalls.length, 1);
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } }), undefined);

		// Custom wake turn (messageType: "custom", no prompt) keeps security mode & discoveryCount=1 AND preserves identical sections.delegation without emitting a duplicate turn message
		const customSections: Record<string, string> = {};
		const customRes = await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "custom",
			message: { role: "custom", customType: "orchestrator-resume", content: "wake" },
			systemPrompt: "base system prompt",
			systemPromptOptions: { sections: customSections },
		});
		assert.equal(customSections[DELEGATION_SECTION], secSections[DELEGATION_SECTION]);
		assert.equal(customRes, undefined);
		assert.equal(setActiveCalls.length, 1);

		// 2nd discovery succeeds, 3rd is blocked (discoveryCount was NOT reset on custom wake turn)
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "src/b.ts" } }), undefined);
		const third = (await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } })) as
			| { block?: boolean }
			| undefined;
		assert.equal(third?.block, true);

		// !direct restores once; another !direct makes 0 redundant setActiveTools calls
		await startPrompt(host, "!direct write a file");
		assert.equal(setActiveCalls.length, 2);
		await startPrompt(host, "!direct write another file");
		assert.equal(setActiveCalls.length, 2);
	});
});

test("hidParentWrite persistence (a): resume/reload with branch { hidden: true } restores write on !direct and /delegation off", async () => {
	// !direct after resume/reload
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [
			{ type: "custom", id: "e-0", customType: DELEGATION_WRITE_ENTRY, data: { hidden: true } },
		];
		// Simulates Pi's _restoreToolsFromTranscript() restoring active tools without "write"
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit"],
			branch,
		});
		const api = host.pi as unknown as { getActiveTools: () => string[] };

		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		assert.equal(
			host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).length,
			0,
		);

		await startPrompt(host, "!direct create src/resumed.ts");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.deepEqual(
			host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).map((e) => e.data),
			[{ hidden: false }],
		);
	});

	// /delegation off after resume/reload
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [
			{ type: "custom", id: "e-0", customType: DELEGATION_WRITE_ENTRY, data: { hidden: true } },
		];
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit"],
			branch,
		});
		const api = host.pi as unknown as { getActiveTools: () => string[] };

		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		await host.runCommand("delegation", "off");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.deepEqual(
			host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).map((e) => e.data),
			[{ hidden: false }],
		);
	});
});

test("hidParentWrite persistence (b): session_tree to a branch without write resets hidParentWrite and does not inject write", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [];
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit", "write"],
			branch,
		});
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};

		// Branch A hid write
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		assert.deepEqual(branch.at(-1)?.data, { hidden: true });

		// Navigate via session_tree to Branch B (no delegation-write entry, active tools lack write)
		branch.length = 0;
		api.setActiveTools(["read", "grep"]);
		await host.fire("session_tree", {});
		assert.deepEqual(api.getActiveTools(), ["read", "grep"]);

		await host.runCommand("delegation", "off");
		assert.deepEqual(api.getActiveTools(), ["read", "grep"]);

		await host.runCommand("delegation", "enforce");
		await startPrompt(host, "!direct inspect files");
		assert.deepEqual(api.getActiveTools(), ["read", "grep"]);
	});
});

test("hidParentWrite persistence (c): session_tree from !direct back to an enforce turn reconstructs hidParentWrite=true", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [];
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit", "write"],
			branch,
		});
		const api = host.pi as unknown as {
			getActiveTools: () => string[];
			setActiveTools: (names: string[]) => void;
		};

		// Turn 1 (enforce) hid write -> { hidden: true }
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		// Turn 2 (!direct) restored write -> { hidden: false }
		await startPrompt(host, "!direct write src/turn2.ts");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.deepEqual(
			branch.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).map((e) => e.data),
			[{ hidden: true }, { hidden: false }],
		);

		// Navigate back to Turn 1: branch ends at { hidden: true }, _restoreToolsFromTranscript() omits write
		branch.splice(1);
		assert.deepEqual(branch.at(-1)?.data, { hidden: true });
		api.setActiveTools(["read", "bash", "edit"]);
		await host.fire("session_tree", {});
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);

		// Subsequent !direct must restore write
		await startPrompt(host, "!direct write src/turn1-retry.ts");
		assert.equal(api.getActiveTools().includes("write"), true);
		assert.deepEqual(branch.at(-1)?.data, { hidden: false });
	});
});

test("hidParentWrite persistence (d): { hidden: false } without system toolsAdded:['write'] still restores write on resume, while confirmed restore + manual removal does not", async () => {
	// Case 1: /delegation off appended { hidden: false }, but Turn 1 system message only had [read, bash, edit]
	// and no Turn 2 system message persisted toolsAdded: [{ name: "write", ... }] before exiting/reloading.
	for (const restoreAction of ["direct", "delegation-off"] as const) {
		await withIsolatedRuntimeEnv(async (cwd) => {
			const branch: Record<string, unknown>[] = [
				{ type: "custom", id: "e-0", customType: DELEGATION_WRITE_ENTRY, data: { hidden: true } },
				{
					type: "message",
					id: "m-1",
					message: {
						role: "system",
						toolsAdded: [
							{ name: "read", description: "Read file", parameters: {} },
							{ name: "bash", description: "Run shell command", parameters: {} },
							{ name: "edit", description: "Edit file", parameters: {} },
						],
					},
				},
				{ type: "custom", id: "e-1", customType: DELEGATION_WRITE_ENTRY, data: { hidden: false } },
			];
			const host = await startRuntimeHost(cwd, {
				activeTools: ["read", "bash", "edit"],
				branch,
			});
			const api = host.pi as unknown as { getActiveTools: () => string[] };

			assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
			assert.equal(
				host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).length,
				0,
			);

			if (restoreAction === "direct") {
				await startPrompt(host, "!direct create src/after-desync-resume.ts");
			} else {
				await host.runCommand("delegation", "off");
			}

			assert.equal(api.getActiveTools().includes("write"), true);
			assert.deepEqual(
				host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).map((e) => e.data),
				[{ hidden: false }],
			);
		});
	}

	// Contrast case 1: { hidden: true } -> { hidden: false } -> Turn 2 system message with toolsAdded: [{ name: "write", ... }]
	// -> Turn 3 manual removal (toolsRemoved: [{ name: "write" }]). Resuming with ["read", "bash", "edit"] keeps
	// hidParentWrite = false and does NOT re-inject "write".
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [
			{ type: "custom", id: "e-0", customType: DELEGATION_WRITE_ENTRY, data: { hidden: true } },
			{
				type: "message",
				id: "m-1",
				message: {
					role: "system",
					toolsAdded: [
						{ name: "read", description: "Read file", parameters: {} },
						{ name: "bash", description: "Run shell command", parameters: {} },
						{ name: "edit", description: "Edit file", parameters: {} },
					],
				},
			},
			{ type: "custom", id: "e-1", customType: DELEGATION_WRITE_ENTRY, data: { hidden: false } },
			{
				type: "message",
				id: "m-2",
				message: {
					role: "system",
					toolsAdded: [{ name: "write", description: "Write file", parameters: {} }],
				},
			},
			{
				type: "message",
				id: "m-3",
				message: {
					role: "system",
					toolsRemoved: [{ name: "write" }],
				},
			},
		];
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit"],
			branch,
		});
		const api = host.pi as unknown as { getActiveTools: () => string[] };

		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		await startPrompt(host, "!direct inspect files");
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		await host.runCommand("delegation", "off");
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		assert.equal(
			host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).length,
			0,
		);
	});

	// Contrast case 2: { m-1 with write } -> { hidden: true } -> { hidden: false } -> { m-3 toolsRemoved: write }.
	// Transcript already had "write" when { hidden: false } was recorded, so hidParentWrite clears immediately
	// and m-3 manual removal stays honored (hidParentWrite stays false on resume).
	await withIsolatedRuntimeEnv(async (cwd) => {
		const branch: Record<string, unknown>[] = [
			{
				type: "message",
				id: "m-1",
				message: {
					role: "system",
					toolsAdded: [
						{ name: "read", description: "Read file", parameters: {} },
						{ name: "bash", description: "Run shell command", parameters: {} },
						{ name: "edit", description: "Edit file", parameters: {} },
						{ name: "write", description: "Write file", parameters: {} },
					],
				},
			},
			{ type: "custom", id: "e-0", customType: DELEGATION_WRITE_ENTRY, data: { hidden: true } },
			{ type: "custom", id: "e-1", customType: DELEGATION_WRITE_ENTRY, data: { hidden: false } },
			{
				type: "message",
				id: "m-3",
				message: {
					role: "system",
					toolsRemoved: [{ name: "write" }],
				},
			},
		];
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit"],
			branch,
		});
		const api = host.pi as unknown as { getActiveTools: () => string[] };

		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		await startPrompt(host, "!direct inspect files");
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		await host.runCommand("delegation", "off");
		assert.deepEqual(api.getActiveTools(), ["read", "bash", "edit"]);
		assert.equal(
			host.appended.filter((e) => e.customType === DELEGATION_WRITE_ENTRY).length,
			0,
		);
	});
});

// --- Ticket #07: orchestrator_record_review & unconditional post-review dirty reset ---

test("Ticket 07 (RB-6 & RB-7): orchestrator_record_review enforces inspection precondition, verdict rules, and unconditional post-review dirty reset", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, {
			activeTools: ["read", "bash", "edit", "write", "codemode", "tool_search"],
		});
		await startPrompt(host, "Implement multi-file feature");

		// Pre-edit read does NOT count as post-edit inspection
		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });

		const t0 = Date.now();
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "coder-1",
			status: "completed",
			role: "coder",
			startedAt: t0,
			finishedAt: t0,
			activitySummary: {
				editedFiles: [
					{ path: "src/a.ts", changedLines: 15, lastEditAt: t0 },
					{ path: "src/b.ts", changedLines: 15, lastEditAt: t0 },
				],
				passedCommands: [{ command: "node --test", at: t0 }],
				lastEditAt: t0,
			},
		});

		// Gate is armed for code-review
		const blockedBefore = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'wip'" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blockedBefore?.block, true);
		assert.match(blockedBefore?.reason ?? "", /code-review/);

		// Calling orchestrator_record_review before post-edit inspection is rejected
		const missingInspect = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "pass",
			scope: "src/a.ts, src/b.ts",
			summary: "Looks clean",
		})) as { isError?: boolean; content: Array<{ text?: string }> };
		assert.equal(missingInspect.isError, true);
		assert.match(missingInspect.content[0]?.text ?? "", /inspect|git diff|read/i);

		// Non-inspection bash commands (ls, git branch -a) and failed git diff do NOT satisfy inspection
		await host.fire("tool_result", nestedCall("cm-rev", 1, "bash", { command: "ls -la" }, { isError: false, content: [] }));
		await host.fire("tool_result", nestedCall("cm-rev", 2, "bash", { command: "git branch -a" }, { isError: false, content: [] }));
		await host.fire("tool_result", nestedCall("cm-rev", 3, "bash", { command: "git diff" }, { isError: true, content: [] }));

		const stillMissingInspect = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "pass",
			scope: "src/a.ts, src/b.ts",
			summary: "Still uninspected",
		})) as { isError?: boolean };
		assert.equal(stillMissingInspect.isError, true);

		// Nested codemode git diff inspection satisfies inspection precondition
		await host.fire("tool_result", nestedCall("cm-rev", 4, "bash", { command: "git diff --stat" }, { isError: false, content: [] }));

		// verdict: "fail" records review metadata but leaves reviewVerified = false (gates stay blocked)
		const failReview = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "fail",
			scope: "src/a.ts, src/b.ts",
			summary: "Missing null check in src/b.ts",
			inspectedPaths: ["src/a.ts", "src/b.ts"],
		})) as { isError?: boolean; details?: { review?: { verdict?: string }; reviewVerified?: boolean } };
		assert.notEqual(failReview.isError, true);
		assert.equal(failReview.details?.reviewVerified, false);

		const blockedAfterFail = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'wip'" },
		})) as { block?: boolean } | undefined;
		assert.equal(blockedAfterFail?.block, true);
		const settleAfterFail = await fireBoundary(host);
		assert.equal(settleAfterFail.continue, true);

		// verdict: "pass" clears commit and settle gates
		const passReview = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "pass",
			scope: "src/a.ts, src/b.ts",
			summary: "Null check verified; clean diff",
			inspectedPaths: ["src/a.ts", "src/b.ts"],
		})) as { isError?: boolean; details?: { reviewVerified?: boolean } };
		assert.notEqual(passReview.isError, true);
		assert.equal(passReview.details?.reviewVerified, true);

		assert.equal(
			await host.fire("tool_call", { toolName: "bash", input: { command: "git commit -m 'feat'" } }),
			undefined,
		);
		const cleanSettle = await fireBoundary(host);
		assert.notEqual(cleanSettle.continue, true);

		// /delegation --json surfaces lastMainReview and lastReviewInspectionAt
		await host.runCommand("delegation", "--json");
		const snapshot = JSON.parse(String(host.messages.at(-1)?.message.content ?? "{}")) as {
			state: {
				lastReviewInspectionAt?: number;
				lastMainReview?: { verdict?: string; scope?: string; summary?: string; inspectedPaths?: string[] };
			};
		};
		assert.ok((snapshot.state.lastReviewInspectionAt ?? 0) > 0);
		assert.equal(snapshot.state.lastMainReview?.verdict, "pass");
		assert.equal(snapshot.state.lastMainReview?.scope, "src/a.ts, src/b.ts");
		assert.deepEqual(snapshot.state.lastMainReview?.inspectedPaths, ["src/a.ts", "src/b.ts"]);

		// Small follow-up edit (1 file, 1 line) unconditionally clears reviewVerified and re-arms code-review gate
		await startPrompt(host, "Fix one tiny line");
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/a.ts", oldText: "1", newText: "2" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: "1", newText: "2" },
			isError: false,
			content: [],
		});
		// Pass tests after follow-up edit so only code-review remains
		await host.fire("tool_result", {
			toolName: "bash",
			input: { command: "node --test" },
			isError: false,
			content: [],
		});

		const rearmedCommit = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'follow-up'" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(rearmedCommit?.block, true);
		assert.match(rearmedCommit?.reason ?? "", /code-review/);

		// Calling orchestrator_record_review before re-inspecting after the follow-up edit is rejected
		const staleInspect = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "accepted_with_notes",
			scope: "src/a.ts",
			summary: "Should fail without post-follow-up read",
		})) as { isError?: boolean };
		assert.equal(staleInspect.isError, true);

		// Post-follow-up nested read satisfies inspection, and accepted_with_notes clears the gate
		await host.fire("tool_result", nestedCall("cm-rev", 5, "read", { path: "src/a.ts" }, { isError: false, content: [] }));
		const acceptedNotes = (await host.callTool(RECORD_REVIEW_TOOL, {
			verdict: "accepted_with_notes",
			scope: "src/a.ts follow-up",
			summary: "Minor follow-up verified; style nit deferred",
		})) as { isError?: boolean; details?: { reviewVerified?: boolean } };
		assert.notEqual(acceptedNotes.isError, true);
		assert.equal(acceptedNotes.details?.reviewVerified, true);
		assert.equal(
			await host.fire("tool_call", { toolName: "bash", input: { command: "git commit -m 'follow-up'" } }),
			undefined,
		);
	});
});

test("Ticket 07 (RB-7): orchestrator_record_review uses codemode exposure under codemode/tool_search, transitions cleanly, and is absent on worker", async () => {
	for (const activeTool of ["codemode", "tool_search"]) {
		await withIsolatedRuntimeEnv(async (cwd) => {
			let activeTools = ["read", "bash", "edit", RECORD_REVIEW_TOOL];
			const host = createFakeHost({ sessionId: `record-review-${activeTool}`, cwd, trusted: true });
			const api = host.pi as unknown as {
				getActiveTools: () => string[];
				setActiveTools: (names: string[]) => void;
			};
			api.getActiveTools = () => [...activeTools];
			api.setActiveTools = (names: string[]) => {
				activeTools = [...names];
			};
			orchestratorExtension(host.pi, { role: "parent" });

			await host.fire("session_start", {});
			assert.equal(host.tools.get(RECORD_REVIEW_TOOL)?.exposure, undefined);
			assert.equal(activeTools.includes(RECORD_REVIEW_TOOL), true);

			activeTools = [...activeTools, activeTool];
			await host.fire("before_agent_start", { systemPromptOptions: { sections: {} } });
			assert.equal(host.tools.get(RECORD_REVIEW_TOOL)?.exposure, "codemode");
			assert.equal(
				activeTools.includes(RECORD_REVIEW_TOOL),
				false,
				`orchestrator_record_review must be removed from activeTools when transitioning to ${activeTool}`,
			);
		});
	}

	// Worker never registers orchestrator_record_review
	await withIsolatedRuntimeEnv(async (cwd) => {
		const worker = await startRuntimeHost(cwd, {
			role: "worker",
			activeTools: ["read", "bash", "edit", "write", "codemode"],
		});
		assert.equal(worker.tools.has(RECORD_REVIEW_TOOL), false);
	});
});

test("read-only bash guardrail returns role-accurate block messages in enforce and warn modes (top-level and nested codemode)", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, { activeTools: ["read", "bash", "edit", "codemode"] });
		await startPrompt(host, "Investigate repository files");

		// 1. Compound/subshell/redirect command starting with ls -> names constructs & suggests split / explore
		const compound = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "ls -la && (ls -la docs 2>/dev/null || true)" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(compound?.block, true);
		assert.match(compound?.reason ?? "", /&&/);
		assert.match(compound?.reason ?? "", /subshell/i);
		assert.match(compound?.reason ?? "", /explore/);
		assert.doesNotMatch(compound?.reason ?? "", /role:\s*'coder'/);

		// 2. Unsupported pipe sinks (direct and nested codemode) -> names pipe sink & suggests explore / filtering
		const gitLsFilesPipe = (await host.fire(
			"tool_call",
			nestedCall("cm-bash", 1, "bash", { command: "git ls-files | grep -iE 'pe[-_]?hc'" }),
		)) as { block?: boolean; reason?: string } | undefined;
		assert.equal(gitLsFilesPipe?.block, true);
		assert.match(gitLsFilesPipe?.reason ?? "", /\| grep/);
		assert.match(gitLsFilesPipe?.reason ?? "", /head.*tail.*wc.*cat/i);
		assert.match(gitLsFilesPipe?.reason ?? "", /explore/);
		assert.doesNotMatch(gitLsFilesPipe?.reason ?? "", /role:\s*'coder'/);

		const gitLogPipe = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git log -n 10 | grep foo" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(gitLogPipe?.block, true);
		assert.match(gitLogPipe?.reason ?? "", /\| grep/);
		assert.match(gitLogPipe?.reason ?? "", /without the pipe|filter/i);
		assert.match(gitLogPipe?.reason ?? "", /explore/);
		assert.doesNotMatch(gitLogPipe?.reason ?? "", /role:\s*'coder'/);

		// 3. Bare git ls-files and read-only search commands: the first per-turn
		// off-list read-only bash soft-warns + proceeds (R1), the rest hard-block
		// pointing to direct tools or explore (not coder)
		const firstSoft = await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git ls-files" },
		});
		assert.equal(firstSoft, undefined, "first per-turn off-list read-only bash warns + proceeds (R1)");
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /git ls-files/.test(n.message) && /explore/.test(n.message),
			),
		);
		for (const cmd of ["rg -n foo src/", "find . -name '*.ts'"]) {
			const searchRes = (await host.fire("tool_call", {
				toolName: "bash",
				input: { command: cmd },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(searchRes?.block, true);
			assert.match(searchRes?.reason ?? "", /explore/);
			assert.doesNotMatch(searchRes?.reason ?? "", /role:\s*'coder'/);
		}

		// 4. Mutating/test/general shell commands still route to coder
		for (const cmd of ["npm test", "pytest", "git checkout -b feat", "rm -rf /tmp/scratch"]) {
			const coderRes = (await host.fire("tool_call", {
				toolName: "bash",
				input: { command: cmd },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(coderRes?.block, true);
			assert.match(coderRes?.reason ?? "", /coder/);
		}

		// 5. Warn mode emits the same role-accurate reason without blocking (R1
		// never engages outside enforce)
		await host.runCommand("delegation", "warn");
		host.notifications.length = 0;
		const warnAllowed = await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git log -n 10 | grep foo" },
		});
		assert.equal(warnAllowed, undefined);
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /\| grep/.test(n.message) && /explore/.test(n.message)),
		);
	});
});

test("R1 soft-first bash: the first per-turn off-list read-only bash command warns + proceeds (top-level and nested codemode), the second same-turn violation hard-denies, mutating commands deny on the first offense, and the next prompt re-arms the warn", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd, { activeTools: ["read", "bash", "edit", "codemode"] });
		await startPrompt(host, "Investigate repository files");

		// (a) First off-list read-only bash of the turn: allowed with a steering
		// warning naming delegation, not a possibly-unloaded direct tool
		const softCmd = 'grep -ril "FDE" /workspace --include="*.md"';
		assert.equal(
			await host.fire("tool_call", { toolName: "bash", input: { command: softCmd } }),
			undefined,
			"first per-turn off-list read-only bash warns + proceeds (R1)",
		);
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /explore/.test(n.message) && /grep/.test(n.message),
			),
		);

		// Search tools with exec/write capabilities never take the soft path
		// (deny-by-default: `rg --pre` executes a command per file), so `rg`
		// hard-denies even though the bash warn is still unconsumed
		const rgCall = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "rg -n FDE src/" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(rgCall?.block, true, "rg is not a pure reader and never takes the soft path");
		assert.match(rgCall?.reason ?? "", /explore/);

		// (b) Second same-turn bash violation (soft class): hard block with the reason
		const second = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git ls-files" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(second?.block, true, "second same-turn bash violation hard-denies");
		assert.match(second?.reason ?? "", /git ls-files/);
		assert.match(second?.reason ?? "", /explore/);

		// (d) The next user prompt resets the warn-once. Nested codemode bash
		// calls share the top-level accounting: the nested soft call consumes
		// the shared warn (RB-7 parity), so the later top-level soft call denies.
		await startPrompt(host, "Investigate again");
		assert.equal(
			await host.fire("tool_call", nestedCall("cm-soft", 1, "bash", { command: "grep -rn FDE src/" })),
			undefined,
			"nested codemode bash warns + proceeds on the first per-turn soft offense",
		);
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /explore/.test(n.message) && /grep/.test(n.message),
			),
		);
		const afterNested = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: softCmd },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(afterNested?.block, true, "top-level soft call after the nested warn hard-denies");
		assert.match(afterNested?.reason ?? "", /explore/);



		// (c) Mutating gh command: hard-deny on the FIRST offense of a turn (never soft)
		await startPrompt(host, "Implement a fix");
		const prEdit = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "gh pr edit 21 --base dev" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(prEdit?.block, true, "mutating bash hard-denies on the first offense (never soft)");
		assert.match(prEdit?.reason ?? "", /coder/);

		// Disallowed constructs hard-deny on the first offense too
		const compound = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git status && ls docs" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(compound?.block, true, "chained/construct bash hard-denies on the first offense");
		assert.match(compound?.reason ?? "", /&&/);
	});
});

test("R1 soft-first bash: softFirstOffense: false keeps the hard deny on the first offense", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startRuntimeHost(cwd, { activeTools: ["read", "bash", "edit", "codemode"] });
		await startPrompt(host, "Investigate repository files");

		const first = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: 'grep -ril "FDE" /workspace --include="*.md"' },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(first?.block, true, "toggle off: first read-only bash offense hard-denies");
		assert.match(first?.reason ?? "", /explore/);
		assert.equal(host.notifications.length, 0, "toggle off: no steering warning is emitted");
	});
});

// --- Ticket 04 (R3): discovery budget refills once per turn on reclassification ---

async function fireCustomTurn(
	host: FakeHost,
	content: string,
	sections: Record<string, string> = {},
): Promise<BeforeAgentStartReturn> {
	return (await host.fire("before_agent_start", {
		type: "before_agent_start",
		messageType: "custom",
		message: { role: "custom", customType: "orchestrator-resume", content },
		systemPrompt: "base system prompt",
		systemPromptOptions: { sections },
	})) as BeforeAgentStartReturn;
}

test("Ticket 04 (R3): mid-turn reclassification (implement -> debug) refills the discovery budget once; a second reclassification does not refill; overflow after the refill warns once (R1) then blocks to explore", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		const initialSections: Record<string, string> = {};
		const initialRes = await startPrompt(host, "Implement the retry logic in the API client", initialSections);
		assert.match(initialRes?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);

		// implement budget = 4: four discovery calls land without overflowing
		const implementCalls: [string, Record<string, unknown>][] = [
			["read", { path: "a.ts" }],
			["grep", { pattern: "retry" }],
			["find", { pattern: "*.ts" }],
			["ls", { path: "." }],
		];
		for (const [toolName, input] of implementCalls) {
			assert.equal(await host.fire("tool_call", { toolName, input }), undefined);
		}

		// Mid-turn task-shape change: a custom wake/follow-up that reads as a debug task
		const sections: Record<string, string> = {};
		const refillRes = await fireCustomTurn(host, "Debug why the checkout test fails with a stack trace", sections);
		assert.equal(sections[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.equal(refillRes?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
		assert.equal(refillRes?.message?.display, false);
		assert.match(
			refillRes?.message?.content ?? "",
			/Mode: debug \(direct discovery budget: 5\)\./,
			"reclassification adopts the debug mode and budget",
		);

		// The refill grants the debug budget (5) as fresh calls
		for (let i = 0; i < 5; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `b-${i}.ts` } }), undefined);
		}

		// R1 layering intact: the first overflow of the turn warns + steers, the second hard-denies
		const warned = await host.fire("tool_call", { toolName: "grep", input: { pattern: "x" } });
		assert.equal(warned, undefined, "first over-budget call after the refill warns and proceeds (R1)");
		assert.ok(
			host.notifications.some(
				(n) =>
					n.type === "warning" &&
					/Discovery budget exceeded \(5\/5 calls in "debug" mode\)/.test(n.message) &&
					/explore/.test(n.message),
			),
		);
		const blocked = (await host.fire("tool_call", { toolName: "find", input: { pattern: "*" } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(blocked?.block, true, "second over-budget call after the refill blocks");
		assert.match(blocked?.reason ?? "", /Discovery budget exceeded \(5\/5 calls in "debug" mode\)/);
		assert.match(blocked?.reason ?? "", /role: "explore"/);

		// A second reclassification in the same turn does NOT refill
		const sections2: Record<string, string> = {};
		const secondRes = await fireCustomTurn(host, "Review the PR diff on this branch", sections2);
		assert.equal(sections2[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.equal(secondRes, undefined, "non-reclassifying custom turn emits no new turn directive");
		const afterSecond = (await host.fire("tool_call", { toolName: "ls", input: { path: "." } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(afterSecond?.block, true, "still over budget after the non-refilling reclassification");
		assert.match(afterSecond?.reason ?? "", /Discovery budget exceeded/);

		// A shape-less custom message (plain wake prose) never reclassifies
		const sections3: Record<string, string> = {};
		const wakeRes = await fireCustomTurn(host, "wake", sections3);
		assert.equal(sections3[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.equal(wakeRes, undefined);
	});
});

test("Ticket 04 (R3): discoveryReclassifyRefill: false restores the fixed per-turn budget (mid-turn reclassification is a no-op)", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, delegation: { discoveryReclassifyRefill: false } }),
		);
		const host = await startRuntimeHost(cwd);
		const initialSections: Record<string, string> = {};
		const initialRes = await startPrompt(host, "Implement the retry logic in the API client", initialSections);
		assert.match(initialRes?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);

		for (let i = 0; i < 4; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `a-${i}.ts` } }), undefined);
		}

		const sections: Record<string, string> = {};
		const customRes = await fireCustomTurn(host, "Debug why the checkout test fails with a stack trace", sections);
		assert.equal(sections[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.equal(customRes, undefined, "with the toggle off the turn classification stays fixed");

		// Fixed budget: first overflow warns (R1), second blocks with the explore routing
		assert.equal(await host.fire("tool_call", { toolName: "grep", input: { pattern: "x" } }), undefined);
		assert.ok(
			host.notifications.some((n) =>
				n.type === "warning" && /Discovery budget exceeded \(4\/4 calls in "implement" mode\)/.test(n.message),
			),
		);
		const blocked = (await host.fire("tool_call", { toolName: "ls", input: { path: "." } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(blocked?.block, true);
		assert.match(blocked?.reason ?? "", /Discovery budget exceeded \(4\/4 calls in "implement" mode\)/);
		assert.match(blocked?.reason ?? "", /role: "explore"/);
	});
});

test("Ticket 04 (R3): the next user prompt resets the budget and re-arms the once-per-turn refill", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		const initialSections: Record<string, string> = {};
		await startPrompt(host, "Implement the retry logic in the API client", initialSections);
		for (let i = 0; i < 4; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `a-${i}.ts` } }), undefined);
		}

		// Consume the one refill of the first turn (implement -> debug, budget 5)
		const refillSections: Record<string, string> = {};
		const refillRes = await fireCustomTurn(host, "Debug why the checkout test fails", refillSections);
		assert.equal(refillSections[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.match(refillRes?.message?.content ?? "", /Mode: debug \(direct discovery budget: 5\)\./);
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "b.ts" } }), undefined);

		// Next user prompt: full reset back to implement/4 and the refill flag is re-armed
		const nextSections: Record<string, string> = {};
		const nextRes = await startPrompt(host, "Implement something else entirely", nextSections);
		assert.equal(nextSections[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.match(nextRes?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);
		for (let i = 0; i < 4; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `c-${i}.ts` } }), undefined);
		}
		assert.equal(await host.fire("tool_call", { toolName: "grep", input: { pattern: "x" } }), undefined, "R1 warn on first overflow of the new turn");
		const blocked = (await host.fire("tool_call", { toolName: "ls", input: { path: "." } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(blocked?.block, true, "second overflow of the new turn blocks");

		// The refill is available again in the new turn
		const refill2: Record<string, string> = {};
		const refill2Res = await fireCustomTurn(host, "Debug the crash in the worker", refill2);
		assert.equal(refill2[DELEGATION_SECTION], initialSections[DELEGATION_SECTION]);
		assert.match(refill2Res?.message?.content ?? "", /Mode: debug \(direct discovery budget: 5\)\./);
		for (let i = 0; i < 5; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `d-${i}.ts` } }), undefined);
		}
	});
});

// --- Change 2: Worker read-only bash enforcement for explore/research ------

test("delegated worker runtime enforces read-only bash for explore/research while keeping parent gates disabled, and leaves coder unrestricted", async () => {
	for (const workerRole of ["explore", " Research "] as const) {
		await withIsolatedRuntimeEnv(async (cwd) => {
			await withEnv({ PI_SUBAGENT_ROLE: workerRole }, async () => {
				const host = await startRuntimeHost(cwd, {
					role: "worker",
					activeTools: ["read", "grep", "find", "ls", "bash", "write"],
				});
				const api = host.pi as unknown as { getActiveTools: () => string[] };
				const sections: Record<string, string> = {};
				await startPrompt(host, "Search the codebase", sections);

				// Parent-only gates remain disabled on workers
				assert.equal(sections[DELEGATION_SECTION], undefined, "no delegation prompt section for worker");
				assert.equal(host.commands.has("delegation"), false, "no /delegation command for worker");
				assert.equal(api.getActiveTools().includes("write"), true, "write is not hidden by parent rules");
				for (let i = 0; i < 12; i += 1) {
					assert.equal(
						await host.fire("tool_call", { toolName: "read", input: { path: `file-${i}.ts` } }),
						undefined,
						"no discovery budget limit for explore/research worker",
					);
				}

				// Read-only bash commands are allowed
				for (const cmd of ["ls -la", "stat foo", "git log -n 5", "wc -l README.md"]) {
					assert.equal(
						await host.fire("tool_call", { toolName: "bash", input: { command: cmd } }),
						undefined,
						`expected read-only bash allowed for ${workerRole.trim()}: ${cmd}`,
					);
				}

				// Mutating/disallowed bash & powershell commands are blocked with worker-specific reason (never telling worker to call subagent)
				for (const [toolName, cmd, expectedPattern] of [
					["bash", "rm -rf /tmp/foo", /read-only.*allows single simple commands only/i],
					["bash", "git commit -m 'bad'", /read-only.*allows single simple commands only/i],
					["bash", "ls > out.txt", /redirect/i],
					["powershell", "git push origin main", /read`\/`grep`\/`find/i],
				] as const) {
					const res = (await host.fire("tool_call", { toolName, input: { command: cmd } })) as
						| { block?: boolean; reason?: string }
						| undefined;
					assert.equal(res?.block, true, `expected ${toolName} "${cmd}" blocked for ${workerRole.trim()}`);
					assert.match(res?.reason ?? "", expectedPattern);
					assert.doesNotMatch(res?.reason ?? "", /\bsubagent\s*\(/i, "worker must not be told to call subagent(...)");
				}

				// Settle gate remains disabled (report-only for worker)
				const settle = await fireBoundary(host);
				assert.notEqual(settle.continue, true);
			});
		});
	}

	// Coder worker runtime retains unrestricted bash
	await withIsolatedRuntimeEnv(async (cwd) => {
		await withEnv({ PI_SUBAGENT_ROLE: "coder" }, async () => {
			const host = await startRuntimeHost(cwd, {
				role: "worker",
				activeTools: ["read", "edit", "write", "bash"],
			});
			await startPrompt(host, "Implement and test");
			for (const cmd of ["rm -rf /tmp/foo", "git commit -m 'ok'", "npm test", "echo hi > out.txt"]) {
				assert.equal(
					await host.fire("tool_call", { toolName: "bash", input: { command: cmd } }),
					undefined,
					`coder worker must allow unrestricted bash: ${cmd}`,
				);
			}
		});
	});
});

test('mode: "warn" returns DELEGATION_TURN_MESSAGE_TYPE on prompt start', async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await withEnv({ [DELEGATION_ENV]: "warn" }, async () => {
			const host = await startRuntimeHost(cwd);
			const sections: Record<string, string> = {};
			const res = await startPrompt(host, "Implement a helper", sections);
			assert.equal(res?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
			assert.equal(res?.message?.display, false);
			assert.match(res?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);
			assert.match(sections[DELEGATION_SECTION] ?? "", /Pragmatic Orchestrator Delegation \(warn\)/);
		});
	});
});

test("!direct turn followed by mid-turn reclassification preserves (!direct active for this turn.) in formatTurnDirective", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		const initialRes = await startPrompt(host, "!direct Implement the retry logic in the API client");
		assert.equal(initialRes?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
		assert.match(
			initialRes?.message?.content ?? "",
			/Mode: implement \(direct discovery budget: 4\)\..*\(!direct active for this turn\.\)/,
		);

		const reclassifiedRes = await fireCustomTurn(host, "Debug why the checkout test fails with a stack trace");
		assert.equal(reclassifiedRes?.message?.customType, DELEGATION_TURN_MESSAGE_TYPE);
		assert.equal(reclassifiedRes?.message?.display, false);
		assert.match(
			reclassifiedRes?.message?.content ?? "",
			/Mode: debug \(direct discovery budget: 5\)\..*\(!direct active for this turn\.\)/,
		);
	});
});

test("custom message with customType DELEGATION_TURN_MESSAGE_TYPE does not trigger mid-turn reclassification", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		const initialRes = await startPrompt(host, "Implement the retry logic in the API client");
		assert.match(initialRes?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);

		const res = (await host.fire("before_agent_start", {
			type: "before_agent_start",
			messageType: "custom",
			message: {
				role: "custom",
				customType: DELEGATION_TURN_MESSAGE_TYPE,
				content: "Debug why the checkout test fails with a stack trace",
			},
			systemPrompt: "base system prompt",
			systemPromptOptions: { sections: {} },
		})) as BeforeAgentStartReturn;

		assert.equal(res, undefined);
		assert.equal(
			host.notifications.some((n) => /Turn reclassified/.test(n.message)),
			false,
		);
	});
});

test("transient failed runSettled followed by reconciled completed runSettled clears reviewVerified and testsVerified and unblocks agent_before_settle", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		const host = await startRuntimeHost(cwd);
		await startPrompt(host, "Implement feature across two files and verify");

		// Simulate coder editing 2 files -> arms both testsRequired and reviewRequired
		const editTime = Date.now();
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "coder-run-1",
			status: "running",
			at: editTime,
		});
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "coder-run-1",
			status: "completed",
			role: "coder",
			cwd,
			startedAt: editTime,
			finishedAt: editTime + 10,
			activitySummary: {
				editedFiles: [
					{ path: "src/a.ts", changedLines: 10, lastEditAt: editTime + 5 },
					{ path: "src/b.ts", changedLines: 5, lastEditAt: editTime + 6 },
				],
				passedCommands: [],
				lastEditAt: editTime + 6,
			},
		});

		// Reviewer run fails transiently (tmux exit before result.json)
		const reviewStart = editTime + 20;
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "reviewer-run-1",
			status: "running",
			at: reviewStart,
		});
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "reviewer-run-1",
			status: "failed",
			role: "reviewer",
			startedAt: reviewStart,
			finishedAt: reviewStart + 5,
			error: "tmux exited",
		});

		// Verify run fails transiently
		const verifyStart = editTime + 30;
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "verify-run-1",
			status: "running",
			at: verifyStart,
		});
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "verify-run-1",
			status: "failed",
			role: "coder",
			startedAt: verifyStart,
			finishedAt: verifyStart + 5,
			error: "tmux exited",
		});

		// Still blocked before reconciliation
		const blocked = await fireBoundary(host);
		assert.equal(blocked.continue, true);

		// Late reconciliation re-emits runSettled with status "completed"
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "reviewer-run-1",
			status: "completed",
			role: "reviewer",
			startedAt: reviewStart,
			finishedAt: reviewStart + 10,
		});
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "verify-run-1",
			status: "completed",
			role: "coder",
			cwd,
			startedAt: verifyStart,
			finishedAt: verifyStart + 10,
			activitySummary: {
				editedFiles: [],
				passedCommands: [{ command: "npm test", at: verifyStart + 8 }],
			},
		});

		// Now completion gates clear and settlement proceeds
		const cleared = await fireBoundary(host);
		assert.notEqual(cleared.continue, true);
	});
});

test("policy: capability checks run before delegation-runtime commit/push shortcut while keeping read-only git/gh unblocked", async () => {
	await withIsolatedRuntimeEnv(async (cwd) => {
		await withEnv({ PI_ALLOW_CAPABILITIES: undefined }, async () => {
			const host = await startRuntimeHost(cwd, { activeTools: ["codemode"] });
			// !direct bypasses delegation-runtime, yet policy must still block unconsented git:push and gh:write
			await startPrompt(host, "!direct push and open PR");

			const pushBlocked = (await host.fire("tool_call", {
				toolName: "bash",
				input: { command: "git push origin feat" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(pushBlocked?.block, true);
			assert.match(pushBlocked?.reason ?? "", /git:push/);

			const prBlocked = (await host.fire("tool_call", {
				toolName: "bash",
				parentToolCallId: "cm-p",
				input: { command: "gh pr create --fill" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(prBlocked?.block, true);
			assert.match(prBlocked?.reason ?? "", /gh:write/);

			// Read-only git/gh remain unblocked
			assert.equal(
				await host.fire("tool_call", { toolName: "bash", input: { command: "git status" } }),
				undefined,
			);
			assert.equal(
				await host.fire("tool_call", { toolName: "bash", input: { command: "gh pr view 1" } }),
				undefined,
			);
		});
	});
});
