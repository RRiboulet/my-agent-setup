import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
	ORCHESTRATION_EVENTS,
	type ChildActivitySummary,
	type RunSettledPayload,
	type RunStartedPayload,
} from "../../orchestrator/events.ts";
import { buildChildRpcPiArgs, type ChildRpcLaunchSpec } from "../handoff.ts";
import subagentExtension, { __test__, type RunRecord } from "../index.ts";
import { createChildActivityTracker } from "../rpc-supervisor.ts";
import { createFakeHost } from "./fake-pi.ts";
import { waitFor, withEnv, withTempAgentDir } from "./helpers.ts";
import { waitForRunStatus, withHarness } from "./lifecycle-harness.ts";

const BASE_SPEC: ChildRpcLaunchSpec = {
	mode: "standalone",
	invocation: ["node", "/usr/lib/pi.js"],
	provider: "dbx",
	model: "some/model",
	thinking: "medium",
	sessionDir: "/run/session",
	sessionId: "run-123",
	name: "pi-agent-abc",
	trusted: false,
	extensionPath: "/ext/index.ts",
};

function flagValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	return index === -1 ? undefined : args[index + 1];
}

test("buildChildRpcPiArgs emits --tools when tools is non-empty and omits it when empty or absent", () => {
	const withTools = buildChildRpcPiArgs({ ...BASE_SPEC, tools: ["read", "grep", "find", "ls"] });
	assert.equal(flagValue(withTools, "--tools"), "read,grep,find,ls");
	assert.equal(flagValue(withTools, "--mode"), "rpc");

	const sanitized = buildChildRpcPiArgs({ ...BASE_SPEC, tools: [" read ", "", "  ", "grep "] });
	assert.equal(flagValue(sanitized, "--tools"), "read,grep");

	const omitted = buildChildRpcPiArgs({ ...BASE_SPEC });
	assert.equal(omitted.includes("--tools"), false);

	const empty = buildChildRpcPiArgs({ ...BASE_SPEC, tools: [] });
	assert.equal(empty.includes("--tools"), false);

	const whitespaceOnly = buildChildRpcPiArgs({ ...BASE_SPEC, tools: [" ", ""] });
	assert.equal(whitespaceOnly.includes("--tools"), false);
});

test("single subagent run preserves role/tools, passes --tools, and emits enriched lifecycle payloads", async () => {
	await withHarness({}, async (h) => {
		const started = await h.call("subagent", {
			task: "inspect repo",
			role: "explore",
			tools: ["read", "grep", "find", "ls"],
		});
		const run = started.details as unknown as RunRecord & { role?: string; tools?: string[] };
		assert.equal(run.role, "explore");
		assert.deepEqual(run.tools, ["read", "grep", "find", "ls"]);

		const spawned = h.spawnedRpc.at(-1);
		assert.ok(spawned, "child RPC process was spawned");
		assert.equal(flagValue(spawned.options.args, "--tools"), "read,grep,find,ls");
		assert.equal(spawned.options.args.includes("subagent_ask"), false);
		assert.equal(spawned.options.env.PI_SUBAGENT_ROLE, "explore");

		const startedEvent = h.events.find((e) => e.channel === ORCHESTRATION_EVENTS.runStarted);
		assert.ok(startedEvent, "orchestrator:run-started was emitted");
		const startedPayload = startedEvent!.data as RunStartedPayload;
		assert.equal(startedPayload.runId, run.id);
		assert.equal(startedPayload.role, "explore");
		assert.equal(startedPayload.provider, run.provider);
		assert.equal(startedPayload.model, run.model);
		assert.equal(startedPayload.startedAt, run.createdAt);

		const activitySummary: ChildActivitySummary = {
			editedFiles: [{ path: "src/index.ts", changedLines: 5 }],
			passedCommands: [{ command: "node --test", at: 1_700_000_001_000 }],
			lastEditAt: 1_700_000_000_900,
		};
		const child = await h.waitForChild(run.id);
		child.emitRecord({
			type: "tool_execution_start",
			toolCallId: "t1",
			toolName: "write",
			args: { path: "src/index.ts", content: "a\nb\nc\nd\ne" },
		});
		child.emitRecord({ type: "tool_execution_end", toolCallId: "t1", toolName: "write", isError: false });
		child.emitRecord({
			type: "tool_execution_start",
			toolCallId: "t2",
			toolName: "bash",
			args: { command: "node --test" },
		});
		child.emitRecord({ type: "tool_execution_end", toolCallId: "t2", toolName: "bash", isError: false });
		await h.completeRun(run as never, { output: "all good" });

		const persistedRun = (await h.readRuns()).find((r) => r.id === run.id) as
			| (RunRecord & { role?: string; tools?: string[]; activitySummary?: ChildActivitySummary })
			| undefined;
		assert.equal(persistedRun?.role, "explore");
		assert.deepEqual(persistedRun?.tools, ["read", "grep", "find", "ls"]);
		assert.equal(persistedRun?.activitySummary?.editedFiles[0]?.path, "src/index.ts");

		await waitFor(() => h.events.some((e) => e.channel === ORCHESTRATION_EVENTS.runSettled));
		const settledEvent = h.events.find((e) => e.channel === ORCHESTRATION_EVENTS.runSettled);
		const settledPayload = settledEvent!.data as RunSettledPayload;
		assert.equal(settledPayload.runId, run.id);
		assert.equal(settledPayload.role, "explore");
		assert.equal(settledPayload.provider, run.provider);
		assert.equal(settledPayload.model, run.model);
		assert.equal(settledPayload.startedAt, run.startedAt ?? run.createdAt);
		assert.equal(settledPayload.activitySummary?.editedFiles[0]?.path, "src/index.ts");
	});
});

test("plan tasks[] preserve role and tools across launch and retries and emit enriched payloads", async () => {
	await withHarness({}, async (h) => {
		const started = await h.call("subagent", {
			tasks: [
				{
					id: "explore-step",
					task: "explore files",
					role: "explore",
					tools: ["read", "grep"],
					retries: 1,
				},
				{
					id: "coder-step",
					task: "edit files",
					role: "coder",
					dependsOn: ["explore-step"],
				},
			],
		});

		const plans = await h.readPlans();
		assert.equal(plans.length, 1);
		const step1Spec = plans[0]!.steps.find((s) => s.id === "explore-step") as
			| { role?: string; tools?: string[] }
			| undefined;
		const step2Spec = plans[0]!.steps.find((s) => s.id === "coder-step") as
			| { role?: string; tools?: string[] }
			| undefined;
		assert.equal(step1Spec?.role, "explore");
		assert.deepEqual(step1Spec?.tools, ["read", "grep"]);
		assert.equal(step2Spec?.role, "coder");
		assert.equal(step2Spec?.tools, undefined);

		const initialRun = (started.details.runs as (RunRecord & { role?: string; tools?: string[] })[])[0]!;
		assert.equal(initialRun.role, "explore");
		assert.deepEqual(initialRun.tools, ["read", "grep"]);

		assert.equal(flagValue(h.spawnedRpc.at(-1)?.options.args ?? [], "--tools"), "read,grep");

		// Fail attempt 1 so retry launches attempt 2; retry must keep role/tools.
		await h.failRun(initialRun, { error: "transient failure" });
		await waitFor(async () => {
			const runs = await h.readRuns();
			return runs.filter((r) => r.stepId === "explore-step").length === 2;
		});

		const runsAfterRetry = await h.readRuns();
		const retryRun = runsAfterRetry.find(
			(r) => r.stepId === "explore-step" && r.id !== initialRun.id,
		) as (RunRecord & { role?: string; tools?: string[] }) | undefined;
		assert.ok(retryRun, "retry run was created");
		assert.equal(retryRun!.role, "explore");
		assert.deepEqual(retryRun!.tools, ["read", "grep"]);
		assert.equal(flagValue(h.spawnedRpc.at(-1)?.options.args ?? [], "--tools"), "read,grep");

		const retryChild = await h.waitForChild(retryRun!.id);
		retryChild.emitRecord({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls -la" } });
		retryChild.emitRecord({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", isError: false });
		await h.completeRun(retryRun!, { output: "found it" });

		// Wait for coder-step to launch and verify it does NOT emit --tools.
		await waitFor(async () => (await h.readRuns()).some((r) => r.stepId === "coder-step"));
		const coderArgs = h.spawnedRpc.at(-1)?.options.args ?? [];
		assert.equal(coderArgs.includes("--tools"), false, "step without tools must not emit --tools");

		const settledEvents = h.events.filter((e) => e.channel === ORCHESTRATION_EVENTS.runSettled);
		const retrySettled = settledEvents.find((e) => (e.data as RunSettledPayload).runId === retryRun!.id);
		assert.ok(retrySettled);
		const payload = retrySettled!.data as RunSettledPayload;
		assert.equal(payload.role, "explore");
		assert.equal(payload.activitySummary?.passedCommands[0]?.command, "ls -la");
	});
});

test("child activity tracker aggregates edit, write, and bash/powershell and ignores errored calls", () => {
	const t = createChildActivityTracker();
	assert.equal(t.getSummary(), undefined, "empty tracker returns undefined");

	// edit with edits[] array
	t.onStart({
		toolCallId: "c1",
		toolName: "edit",
		args: {
			path: "src/a.ts",
			edits: [
				{ oldText: "one\ntwo", newText: "one\ntwo\nthree" }, // max(2, 3) = 3
				{ oldText: "x", newText: "y" }, // max(1, 1) = 1
			],
		},
	});
	t.onEnd({ toolCallId: "c1", toolName: "edit", isError: false });

	// edit with flat oldText/newText fallback on same path
	t.onStart({
		toolCallId: "c2",
		toolName: "edit",
		args: { path: "src/a.ts", oldText: "a\nb\nc\nd", newText: "a" }, // max(4, 1) = 4
	});
	t.onEnd({ toolCallId: "c2", toolName: "edit", isError: false });

	// write on new path
	t.onStart({
		toolCallId: "c3",
		toolName: "write",
		args: { path: "src/b.ts", content: "l1\nl2\nl3\n" }, // 3 lines
	});
	t.onEnd({ toolCallId: "c3", toolName: "write", isError: false });

	// errored edit must be ignored
	t.onStart({
		toolCallId: "c4",
		toolName: "edit",
		args: { path: "src/err.ts", oldText: "a", newText: "b" },
	});
	t.onEnd({ toolCallId: "c4", toolName: "edit", isError: true });

	// passing bash command (trimmed + truncated to 200)
	const longCmd = `  ${"x".repeat(600)}  `;
	t.onStart({ toolCallId: "c5", toolName: "bash", args: { command: longCmd } });
	t.onEnd({ toolCallId: "c5", toolName: "bash", isError: false });

	// errored bash command must be ignored
	t.onStart({ toolCallId: "c6", toolName: "bash", args: { command: "false" } });
	t.onEnd({ toolCallId: "c6", toolName: "bash", isError: true });

	// powershell also tracked
	t.onStart({ toolCallId: "c7", toolName: "powershell", args: { command: " Get-Date " } });
	t.onEnd({ toolCallId: "c7", toolName: "powershell", isError: false });

	const summary = t.getSummary();
	assert.ok(summary);
	assert.equal(summary!.editedFiles.length, 2);
	assert.equal(summary!.editedFiles[0]!.path, "src/a.ts");
	assert.equal(summary!.editedFiles[0]!.changedLines, 8);
	assert.equal(typeof summary!.editedFiles[0]!.lastEditAt, "number");
	assert.equal(summary!.editedFiles[1]!.path, "src/b.ts");
	assert.equal(summary!.editedFiles[1]!.changedLines, 3);
	assert.equal(typeof summary!.editedFiles[1]!.lastEditAt, "number");
	assert.equal(summary!.passedCommands.length, 2);
	assert.equal(summary!.passedCommands[0]!.command, "x".repeat(200));
	assert.equal(summary!.passedCommands[1]!.command, "Get-Date");
	assert.equal(typeof summary!.lastEditAt, "number");

	// passedCommands capped to latest 50 entries
	for (let i = 0; i < 60; i++) {
		t.onStart({ toolCallId: `b-${i}`, toolName: "bash", args: { command: `cmd-${i}` } });
		t.onEnd({ toolCallId: `b-${i}`, toolName: "bash", isError: false });
	}
	const capped = t.getSummary()!;
	assert.equal(capped.passedCommands.length, 50);
	assert.equal(capped.passedCommands[0]!.command, "cmd-10");
	assert.equal(capped.passedCommands.at(-1)!.command, "cmd-59");
});

test("single subagent run with modifier tools preserves modifier syntax and omits subagent_ask", async () => {
	await withHarness({}, async (h) => {
		const started = await h.call("subagent", {
			task: "inspect without write/edit",
			tools: ["-write", "-edit"],
		});
		const run = started.details as unknown as RunRecord & { tools?: string[] };
		assert.deepEqual(run.tools, ["-write", "-edit"]);

		const spawned = h.spawnedRpc.at(-1);
		assert.ok(spawned, "child RPC process was spawned");
		assert.equal(flagValue(spawned.options.args, "--tools"), "-write,-edit");
	});
});

test("single subagent run forwards minimal startup flags, persists trimmed skills, and preserves skills on resume", async () => {
	await withHarness({}, async (h) => {
		const started = await h.call("subagent", {
			task: "run with skills",
			skills: [" skills/tdd/SKILL.md ", "", "  ", "/abs/skills/review/SKILL.md", "skills/tdd/SKILL.md"],
		});
		const run = started.details as unknown as RunRecord & { skills?: string[] };
		assert.deepEqual(run.skills, ["skills/tdd/SKILL.md", "/abs/skills/review/SKILL.md"]);

		const spawned = h.spawnedRpc.at(-1);
		assert.ok(spawned, "child RPC process was spawned");
		for (const flag of ["--no-extensions", "--no-skills", "--no-mcp", "--no-prompt-templates", "--no-themes"]) {
			assert.ok(spawned.options.args.includes(flag), `child args must include ${flag}`);
		}
		assert.equal(flagValue(spawned.options.args, "--mode"), "rpc");
		const skillFlags = spawned.options.args.flatMap((a, i, arr) => (a === "--skill" && arr[i + 1] ? [arr[i + 1]] : []));
		assert.deepEqual(skillFlags, ["skills/tdd/SKILL.md", "/abs/skills/review/SKILL.md"]);

		// Finish run with an existing session file, then resume and verify skills persist onto resumed run and args.
		const sessionFile = path.join(run.runDir, "session", "standalone.jsonl");
		await writeFile(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: run.id, timestamp: new Date().toISOString(), cwd: run.cwd })}\n`, "utf8");
		run.sessionFile = sessionFile;
		await h.completeRun(run as never, { output: "first pass done" });

		const resumed = await h.call("subagent_resume", {
			id: run.id,
			message: "continue with same skills",
		});
		const resumedRun = resumed.details as unknown as RunRecord & { skills?: string[] };
		assert.deepEqual(resumedRun.skills, ["skills/tdd/SKILL.md", "/abs/skills/review/SKILL.md"]);

		const resumedSpawned = h.spawnedRpc.at(-1);
		assert.ok(resumedSpawned, "resumed child RPC process was spawned");
		const resumedSkills = resumedSpawned.options.args.flatMap((a, i, arr) => (a === "--skill" && arr[i + 1] ? [arr[i + 1]] : []));
		assert.deepEqual(resumedSkills, ["skills/tdd/SKILL.md", "/abs/skills/review/SKILL.md"]);
	});
});

test("plan tasks[] preserve skills across launch and retries", async () => {
	await withHarness({}, async (h) => {
		const started = await h.call("subagent", {
			tasks: [
				{
					id: "skill-step",
					task: "step with skills",
					skills: [" skills/tdd/SKILL.md ", "skills/tdd/SKILL.md"],
					retries: 1,
				},
				{
					id: "plain-step",
					task: "step without skills",
					dependsOn: ["skill-step"],
				},
			],
		});

		const initialRun = (started.details.runs as (RunRecord & { skills?: string[] })[])[0]!;
		assert.deepEqual(initialRun.skills, ["skills/tdd/SKILL.md"]);

		const skillFlagsOf = (args: string[]) => args.flatMap((a, i, arr) => (a === "--skill" && arr[i + 1] ? [arr[i + 1]] : []));
		assert.deepEqual(skillFlagsOf(h.spawnedRpc.at(-1)?.options.args ?? []), ["skills/tdd/SKILL.md"]);

		await h.failRun(initialRun, { error: "retry me" });
		await waitFor(async () => {
			const runs = await h.readRuns();
			return runs.filter((r) => r.stepId === "skill-step").length === 2;
		});

		const runsAfterRetry = await h.readRuns();
		const retryRun = runsAfterRetry.find(
			(r) => r.stepId === "skill-step" && r.id !== initialRun.id,
		) as (RunRecord & { skills?: string[] }) | undefined;
		assert.ok(retryRun, "retry run created");
		assert.deepEqual(retryRun!.skills, ["skills/tdd/SKILL.md"]);
		assert.deepEqual(skillFlagsOf(h.spawnedRpc.at(-1)?.options.args ?? []), ["skills/tdd/SKILL.md"]);

		await h.completeRun(retryRun!, { output: "ok" });
		await waitFor(() => h.spawnedRpc.length === 3);
		assert.equal(
			(h.spawnedRpc.at(-1)?.options.args ?? []).includes("--skill"),
			false,
			"step without skills must not emit --skill",
		);
	});
});

test("PI_SUBAGENT_WORKER_EXTENSIONS entries are forwarded and deduplicated", async () => {
	await withHarness({}, async (h) => {
		const sep = path.delimiter;
		const subagentExt = path.resolve(import.meta.dirname, "..", "index.ts");

		await withEnv(
			{
				PI_SUBAGENT_WORKER_EXTENSIONS: `${subagentExt}, /ext/custom-a.ts${sep}/ext/custom-b.ts${sep} /ext/custom-a.ts`,
			},
			async () => {
				await h.call("subagent", { task: "with configured worker extensions" });
			},
		);

		const args = h.spawnedRpc.at(-1)?.options.args ?? [];
		const exts = args.flatMap((a, i, arr) => (a === "--extension" && arr[i + 1] ? [arr[i + 1]] : []));
		assert.equal(exts.length, 3, `expected subagent + 2 extra extensions in: ${exts.join(", ")}`);
		assert.ok(exts.includes("/ext/custom-a.ts"), "custom-a included");
		assert.ok(exts.includes("/ext/custom-b.ts"), "custom-b included");
	});
});

test("PI_SUBAGENT_WORKER_EXTENSIONS preserves scheme specifiers without splitting on scheme colons or resolving paths", async () => {
	await withHarness({}, async (h) => {
		const extFlagsOf = (args: string[]) => args.flatMap((a, i, arr) => (a === "--extension" && arr[i + 1] ? [arr[i + 1]] : []));

		await withEnv(
			{
				PI_SUBAGENT_WORKER_EXTENSIONS: "builtin:llama.cpp,/tmp/custom-ext.ts",
			},
			async () => {
				await h.call("subagent", { task: "with builtin and path worker extensions" });
			},
		);

		const exts = extFlagsOf(h.spawnedRpc.at(-1)?.options.args ?? []);
		assert.equal(exts.length, 3, `expected subagent + 2 worker extensions in: ${exts.join(", ")}`);
		assert.ok(exts.includes("builtin:llama.cpp"));
		assert.ok(exts.includes("/tmp/custom-ext.ts"));

		const schemeSpecifiers = [
			"builtin:llama.cpp",
			"npm:@org/worker-ext",
			"git:https://github.com/org/repo.git",
			"http://localhost:8080/ext.ts",
			"https://example.com:8443/ext.ts",
			"file:///tmp/file-ext.ts",
			"/tmp/custom-ext.ts",
		];
		await withEnv(
			{
				PI_SUBAGENT_WORKER_EXTENSIONS: schemeSpecifiers.join(","),
			},
			async () => {
				await h.call("subagent", { task: "with all scheme specifiers" });
			},
		);

		const schemeExts = extFlagsOf(h.spawnedRpc.at(-1)?.options.args ?? []);
		assert.equal(
			schemeExts.length,
			1 + schemeSpecifiers.length,
			`expected subagent + ${schemeSpecifiers.length} worker extensions in: ${schemeExts.join(", ")}`,
		);
		for (const spec of schemeSpecifiers) {
			assert.ok(schemeExts.includes(spec), `expected verbatim specifier ${spec} in: ${schemeExts.join(", ")}`);
		}
	});
});

test(
	"PI_SUBAGENT_WORKER_EXTENSIONS splits colon-delimited entries without breaking git SSH, URL ports, or scheme colons",
	{ skip: path.delimiter === ";" },
	async () => {
		const colonDelimitedCases: ReadonlyArray<[string, readonly string[]]> = [
			["git:git@github.com:org/repo.git:/tmp/custom-ext.ts", ["git:git@github.com:org/repo.git", "/tmp/custom-ext.ts"]],
			["git:github.com/org/repo@v1.0.0:/tmp/custom-ext.ts", ["git:github.com/org/repo@v1.0.0", "/tmp/custom-ext.ts"]],
			["http://localhost:8080:/tmp/custom-ext.ts", ["http://localhost:8080", "/tmp/custom-ext.ts"]],
			["https://example.com/ext.ts:123/other.ts", ["https://example.com/ext.ts", "123/other.ts"]],
			["builtin:llama.cpp:/tmp/custom-ext.ts", ["builtin:llama.cpp", "/tmp/custom-ext.ts"]],
		];

	for (const [envValue, expectedSpecs] of colonDelimitedCases) {
		await withHarness({}, async (h) => {
			await withEnv(
				{
					PI_SUBAGENT_WORKER_EXTENSIONS: envValue,
				},
				async () => {
					await h.call("subagent", { task: `colon-delimited ${envValue}` });
				},
			);
			assert.equal(h.spawnedRpc.length, 1, `expected single launch for ${envValue}`);
			const colonExts = (h.spawnedRpc[0]?.options.args ?? []).flatMap((a, i, arr) => (a === "--extension" && arr[i + 1] ? [arr[i + 1]] : []));
			assert.equal(
				colonExts.length,
				1 + expectedSpecs.length,
				`expected subagent + ${expectedSpecs.length} worker extensions for ${envValue} in: ${colonExts.join(", ")}`,
			);
			for (const spec of expectedSpecs) {
				assert.ok(colonExts.includes(spec), `expected exact specifier ${spec} for ${envValue}`);
			}
		});
	}
});

test("isReadOnlySubagentRole identifies explore and research regardless of casing/whitespace", () => {
	const isReadOnly = (__test__ as Record<string, unknown>).isReadOnlySubagentRole as (role?: string) => boolean;
	assert.equal(typeof isReadOnly, "function");
	assert.equal(isReadOnly("explore"), true);
	assert.equal(isReadOnly("research"), true);
	assert.equal(isReadOnly(" Explore "), true);
	assert.equal(isReadOnly("RESEARCH"), true);
	assert.equal(isReadOnly("coder"), false);
	assert.equal(isReadOnly("reviewer"), false);
	assert.equal(isReadOnly("security-reviewer"), false);
	assert.equal(isReadOnly(""), false);
	assert.equal(isReadOnly(undefined), false);
});

test("subagent child mode enforces read-only bash for explore/research without orchestratorExtension, including nested codemode calls, and leaves coder unrestricted", async () => {
	const registerChildOnly = async (role: string, runDir: string) => {
		const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>();
		const pi = {
			registerFlag: () => undefined,
			getFlag: () => undefined,
			registerTool: () => {
				throw new Error("read-only child must not register parent tools");
			},
			registerMessageRenderer: () => undefined,
			on: (event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown> | unknown) => {
				const list = handlers.get(event) ?? [];
				list.push(handler);
				handlers.set(event, list);
				return () => {
					handlers.set(
						event,
						(handlers.get(event) ?? []).filter((h) => h !== handler),
					);
				};
			},
			getThinkingLevel: () => "medium",
			sendMessage: () => undefined,
			exec: async () => ({ code: 0, stdout: "", stderr: "" }),
		};
		await withEnv(
			{
				PI_TMUX_SUBAGENT_CHILD: "1",
				PI_TMUX_SUBAGENT_RESULT: path.join(runDir, "result.json"),
				PI_SUBAGENT_ROLE: role,
			},
			async () => {
				subagentExtension(pi as never);
				// Trigger session_start so PI_SUBAGENT_ROLE is scrubbed; enforcement must keep using the latched role.
				for (const handler of handlers.get("session_start") ?? []) {
					await handler({}, { sessionManager: { getSessionFile: () => path.join(runDir, "child.jsonl"), getBranch: () => [] } });
				}
				assert.equal(process.env.PI_SUBAGENT_ROLE, undefined, "session_start must scrub PI_SUBAGENT_ROLE");
			},
		);
		return {
			fireToolCall: async (event: Record<string, unknown>) => {
				for (const handler of handlers.get("tool_call") ?? []) {
					const result = await handler(event, {});
					if (result !== undefined) return result;
				}
				return undefined;
			},
		};
	};

	await withTempAgentDir(async (agentDir) => {
		for (const role of ["explore", " Research "] as const) {
			const runDir = path.join(agentDir, "tmux-subagents", "session", `child-ro-${role.trim().toLowerCase()}`);
			await mkdir(runDir, { recursive: true });
			const child = await registerChildOnly(role, runDir);

			// Direct and nested codemode read-only bash/powershell commands are allowed
			for (const cmd of ["ls -la", "stat package.json", "wc -l README.md", "git status", "git log -n 5"]) {
				assert.equal(
					await child.fireToolCall({ toolName: "bash", toolCallId: "tc-1", input: { command: cmd } }),
					undefined,
					`expected direct bash allowed for ${role.trim()}: ${cmd}`,
				);
				assert.equal(
					await child.fireToolCall({
						toolName: "bash",
						toolCallId: "cm-1/1",
						parentToolCallId: "cm-1",
						input: { command: cmd },
					}),
					undefined,
					`expected nested codemode bash allowed for ${role.trim()}: ${cmd}`,
				);
			}

			// Non-bash tools are untouched
			assert.equal(
				await child.fireToolCall({ toolName: "read", toolCallId: "tc-r", input: { path: "README.md" } }),
				undefined,
			);

			// Disallowed direct and nested codemode bash & powershell commands are blocked with worker-specific guidance
			for (const [toolName, cmd, expectedPattern] of [
				["bash", "rm -rf /tmp/foo", /read-only.*allows single simple commands only/i],
				["bash", "git status && ls", /chaining|redirect|subshell/i],
				["bash", "ls > out.txt", /redirect/i],
				["powershell", "git push origin main", /read`\/`grep`\/`find/i],
				["powershell", "npm test", /read`\/`grep`\/`find`\/`ls/],
			] as const) {
				const directRes = (await child.fireToolCall({
					toolName,
					toolCallId: "tc-bad",
					input: { command: cmd },
				})) as { block?: boolean; reason?: string } | undefined;
				assert.equal(directRes?.block, true, `expected direct ${toolName} "${cmd}" blocked for ${role.trim()}`);
				assert.match(directRes?.reason ?? "", expectedPattern);
				assert.doesNotMatch(directRes?.reason ?? "", /\bsubagent\s*\(/i);

				const nestedRes = (await child.fireToolCall({
					toolName,
					toolCallId: "cm-2/1",
					parentToolCallId: "cm-2",
					input: { command: cmd },
				})) as { block?: boolean; reason?: string } | undefined;
				assert.equal(nestedRes?.block, true, `expected nested ${toolName} "${cmd}" blocked for ${role.trim()}`);
				assert.match(nestedRes?.reason ?? "", expectedPattern);
				assert.doesNotMatch(nestedRes?.reason ?? "", /\bsubagent\s*\(/i);
			}
		}

		// Coder worker child remains unrestricted for both direct and nested codemode bash/powershell
		const coderDir = path.join(agentDir, "tmux-subagents", "session", "child-coder");
		await mkdir(coderDir, { recursive: true });
		const coder = await registerChildOnly("coder", coderDir);
		for (const [toolName, cmd] of [
			["bash", "rm -rf /tmp/foo"],
			["bash", "npm test"],
			["powershell", "git commit -m 'ok'"],
		] as const) {
			assert.equal(
				await coder.fireToolCall({ toolName, toolCallId: "tc-c", input: { command: cmd } }),
				undefined,
				`coder direct ${toolName} must remain allowed: ${cmd}`,
			);
			assert.equal(
				await coder.fireToolCall({
					toolName,
					toolCallId: "cm-3/1",
					parentToolCallId: "cm-3",
					input: { command: cmd },
				}),
				undefined,
				`coder nested ${toolName} must remain allowed: ${cmd}`,
			);
		}

		// reviewer and security-reviewer must also keep unrestricted bash in child mode
		for (const role of ["reviewer", "security-reviewer"] as const) {
			const revDir = path.join(agentDir, "tmux-subagents", "session", `child-${role}`);
			await mkdir(revDir, { recursive: true });
			const child = await registerChildOnly(role, revDir);
			for (const [toolName, cmd] of [
				["bash", "npm test"],
				["bash", "git status && npm test"],
				["powershell", "node --test"],
			] as const) {
				assert.equal(
					await child.fireToolCall({ toolName, toolCallId: `tc-${role}`, input: { command: cmd } }),
					undefined,
					`${role} direct ${toolName} must remain allowed: ${cmd}`,
				);
				assert.equal(
					await child.fireToolCall({
						toolName,
						toolCallId: `cm-${role}/1`,
						parentToolCallId: `cm-${role}`,
						input: { command: cmd },
					}),
					undefined,
					`${role} nested ${toolName} must remain allowed: ${cmd}`,
				);
			}
		}
	});
});

test("worker loop-breaker blocks repeated calls without instructing worker to call orchestrator_override", async () => {
	await withTempAgentDir(async () => {
		const host = createFakeHost();
		await withEnv(
			{
				PI_TMUX_SUBAGENT_CHILD: "1",
				PI_SUBAGENT_ROLE: "coder",
			},
			() => {
				subagentExtension(host.pi);
			},
		);

		const input = { command: "npm test" };
		for (let i = 1; i <= 2; i++) {
			assert.equal(await host.fire("tool_call", { toolName: "bash", toolCallId: `r-${i}`, input }), undefined);
			await host.fire("tool_result", {
				toolName: "bash",
				toolCallId: `r-${i}`,
				input,
				isError: true,
				content: [{ type: "text", text: "exit code 1" }],
			});
		}

		const blocked = (await host.fire("tool_call", { toolName: "bash", toolCallId: "r-3", input })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(blocked?.block, true);
		assert.match(blocked?.reason ?? "", /loop breaker/i);
		assert.doesNotMatch(blocked?.reason ?? "", /orchestrator_override/);
	});
});

test("subagent_resume with mode='follow_up' sends RPC follow_up to a live worker", async () => {
	await withHarness({}, async (h) => {
		const run = (await h.call("subagent", { task: "initial work" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);

		const res = await h.call("subagent_resume", {
			id: run.id,
			message: "also check edge cases",
			mode: "follow_up",
		});
		assert.match(res.text, /Sent follow-up message to live subagent/);
		const followUps = child.commands.filter((cmd) => cmd.type === "follow_up");
		assert.equal(followUps.length, 1);
		assert.equal(followUps[0]?.message, "also check edge cases");
	});
});

