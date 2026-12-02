import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";

import { createSubagentExtension, type RunRecord } from "../index.ts";
import { startRpcWorker } from "../rpc-supervisor.ts";
import { createFakeRpcSpawner } from "./rpc-harness.ts";
import { waitFor, withEnv, withTempAgentDir } from "./helpers.ts";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";

function createTestHost(opts: {
	cwd?: string;
	hasUI?: boolean;
	selectHandler?: (title: string, options: string[]) => Promise<string | undefined>;
	spawnRpc?: ReturnType<typeof createFakeRpcSpawner>["spawnRpc"];
}) {
	const tools = new Map<string, Record<string, unknown>>();
	const handlers = new Map<string, ((...args: unknown[]) => unknown)[]>();
	const selectCalls: { title: string; options: string[] }[] = [];

	const pi = {
		registerFlag: () => undefined,
		registerCommand: () => undefined,
		getFlag: () => undefined,
		registerTool: (tool: Record<string, unknown>) => {
			tools.set(tool.name as string, tool);
		},
		registerMessageRenderer: () => undefined,
		registerEntryRenderer: () => undefined,
		on: (event: string, handler: (...args: unknown[]) => unknown) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => undefined;
		},
		getThinkingLevel: () => "medium",
		getActiveTools: () => ["read", "bash", "edit", "write"],
		sendMessage: () => undefined,
		appendEntry: () => undefined,
		events: {
			emit: () => undefined,
			on: () => () => undefined,
		},
		exec: async () => ({ code: 0, stdout: "", stderr: "" }),
	};

	const ctx = {
		cwd: opts.cwd ?? process.cwd(),
		mode: "tui",
		hasUI: opts.hasUI ?? true,
		isProjectTrusted: () => true,
		sessionManager: {
			getSessionId: () => SESSION_ID,
			getSessionFile: () => undefined,
			getEntries: () => [],
			getBranch: () => [],
			getLeafId: () => null,
		},
		model: { provider: "dbx", id: "parent/model" },
		ui: {
			notify: () => undefined,
			confirm: async () => true,
			select: async (title: string, options: string[]) => {
				selectCalls.push({ title, options });
				if (opts.selectHandler) return opts.selectHandler(title, options);
				return options[0];
			},
			input: async () => undefined,
			editor: async () => undefined,
			setWidget: () => undefined,
			setStatus: () => undefined,
			setFooter: () => undefined,
		},
	};

	const ext = createSubagentExtension(opts.spawnRpc ? { spawnRpc: opts.spawnRpc } : {});
	ext(pi as never);

	const fire = async (event: string, payload: Record<string, unknown> = {}) => {
		let lastResult: unknown;
		for (const h of handlers.get(event) ?? []) {
			const res = await h(payload, ctx);
			if (res !== undefined) lastResult = res;
		}
		return lastResult;
	};

	const call = async (name: string, params: Record<string, unknown>) => {
		const tool = tools.get(name);
		assert.ok(tool, `tool ${name} registered`);
		return (tool.execute as (...args: unknown[]) => Promise<Record<string, unknown>>)(
			"call-1",
			params,
			undefined,
			undefined,
			ctx,
		);
	};

	return { fire, call, selectCalls, ctx };
}

test("subagent propagates capabilities & role-default maxTurns, and scrubs PI_SUBAGENT_CAPABILITIES in child mode", async () => {
	await withTempAgentDir(async () => {
		const spawner = createFakeRpcSpawner();
		const host = createTestHost({ spawnRpc: spawner.spawnRpc });
		await host.fire("session_start");

		const coderRes = await host.call("subagent", {
			task: "implement feature",
			role: "coder",
			capabilities: ["git:push", "env:deploy"],
		});
		const coderRun = coderRes.details as RunRecord & { capabilities?: string[]; maxTurns?: number };
		assert.deepEqual(coderRun.capabilities, ["git:push", "env:deploy"]);
		assert.equal(coderRun.maxTurns, 30);

		const reviewRes = await host.call("subagent", {
			task: "review diff",
			role: "reviewer",
			maxTurns: 12,
		});
		const reviewRun = reviewRes.details as RunRecord & { capabilities?: string[]; maxTurns?: number };
		assert.equal(reviewRun.capabilities, undefined);
		assert.equal(reviewRun.maxTurns, 12);

		await waitFor(() => spawner.spawned.length === 2);
		assert.equal(spawner.spawned[0]!.options.env.PI_SUBAGENT_CAPABILITIES, "git:push,env:deploy");
		assert.equal(spawner.spawned[1]!.options.env.PI_SUBAGENT_CAPABILITIES, undefined);

		await host.fire("session_shutdown");
	});

	// Child mode env scrubbing
	await withEnv(
		{
			PI_TMUX_SUBAGENT_CHILD: "1",
			PI_SUBAGENT_RPC: "1",
			PI_SUBAGENT_ROLE: "coder",
			PI_ORCHESTRATOR_ROLE: "worker",
			PI_SUBAGENT_CAPABILITIES: "git:push",
		},
		async () => {
			const childHost = createTestHost({});
			assert.equal(process.env.PI_SUBAGENT_CAPABILITIES, undefined, "PI_SUBAGENT_CAPABILITIES scrubbed at init");
			assert.equal(process.env.PI_TMUX_SUBAGENT_CHILD, undefined, "PI_TMUX_SUBAGENT_CHILD scrubbed at init");
			await childHost.fire("session_start");
			assert.equal(process.env.PI_SUBAGENT_ROLE, undefined, "PI_SUBAGENT_ROLE scrubbed at session_start");
			assert.equal(process.env.PI_ORCHESTRATOR_ROLE, undefined, "PI_ORCHESTRATOR_ROLE scrubbed at session_start");
		},
	);
});

test("child worker enforces host-integrity invariants, locked skills, and bounded capabilities[]", async () => {
	await withEnv(
		{
			PI_TMUX_SUBAGENT_CHILD: "1",
			PI_SUBAGENT_RPC: "1",
			PI_SUBAGENT_ROLE: "coder",
			PI_SUBAGENT_CAPABILITIES: "env:deploy",
		},
		async () => {
			const host = createTestHost({
				hasUI: true,
				selectHandler: async () => "Allow once",
			});
			await host.fire("session_start");

			// 1. Hard-block socket chmod (including nested codemode call)
			const chmodBlock = (await host.fire("tool_call", {
				toolName: "bash",
				parentToolCallId: "codemode-1",
				input: { command: "sudo -n chmod 666 /var/run/docker.sock" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(chmodBlock?.block, true);
			assert.match(chmodBlock?.reason ?? "", /sg docker -c/);

			// 2. Hard-block user-only skill read
			const skillBlock = (await host.fire("tool_call", {
				toolName: "read",
				input: { path: "skills/to-spec/SKILL.md" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(skillBlock?.block, true);
			assert.match(skillBlock?.reason ?? "", /to-spec/);

			// 3. Undelegated capability (git:push) blocks immediately without prompting UI
			const pushBlock = (await host.fire("tool_call", {
				toolName: "bash",
				input: { command: "git push origin main" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(pushBlock?.block, true);
			assert.match(pushBlock?.reason ?? "", /git:push/);
			assert.equal(host.selectCalls.length, 0, "must not prompt UI for undelegated capability");

			// 4. Delegated capability (env:deploy) prompts UI with 4-item pre-flight checklist
			const deployRes = await host.fire("tool_call", {
				toolName: "bash",
				input: { command: "terraform apply -auto-approve" },
			});
			assert.equal(deployRes, undefined, "allowed when user selects Allow once");
			assert.equal(host.selectCalls.length, 1);
			assert.match(host.selectCalls[0]!.title, /env:deploy/);
			assert.match(host.selectCalls[0]!.title, /Pre-flight readiness checklist/i);
			assert.deepEqual(host.selectCalls[0]!.options, ["Allow once", "Allow for session", "Deny"]);
		},
	);

	// Headless child (!ctx.hasUI) fails closed unless PI_ALLOW_CAPABILITIES permits it
	await withEnv(
		{
			PI_TMUX_SUBAGENT_CHILD: "1",
			PI_SUBAGENT_RPC: "1",
			PI_SUBAGENT_ROLE: "coder",
			PI_SUBAGENT_CAPABILITIES: "git:push",
			PI_ALLOW_CAPABILITIES: "",
		},
		async () => {
			const headless = createTestHost({ hasUI: false });
			await headless.fire("session_start");
			const blocked = (await headless.fire("tool_call", {
				toolName: "bash",
				input: { command: "git push" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(blocked?.block, true);
			assert.match(blocked?.reason ?? "", /non-interactive|PI_ALLOW_CAPABILITIES/i);
		},
	);
});

test("child worker enforces shared loop-breaker on repeated identical failed tool calls", async () => {
	await withEnv(
		{
			PI_TMUX_SUBAGENT_CHILD: "1",
			PI_SUBAGENT_RPC: "1",
			PI_SUBAGENT_ROLE: "coder",
		},
		async () => {
			const host = createTestHost({});
			await host.fire("session_start");
			await host.fire("turn_start");

			for (let i = 1; i <= 2; i += 1) {
				const callId = `tc-${i}`;
				const before = await host.fire("tool_call", {
					toolName: "bash",
					toolCallId: callId,
					input: { command: "npm test" },
				});
				assert.equal(before, undefined);
				await host.fire("tool_result", {
					toolName: "bash",
					toolCallId: callId,
					input: { command: "npm test" },
					isError: true,
					content: [{ type: "text", text: "Error: test failed at line 42" }],
				});
			}

			// 3rd identical call should trip the loop-breaker
			const third = (await host.fire("tool_call", {
				toolName: "bash",
				toolCallId: "tc-3",
				input: { command: "npm test" },
			})) as { block?: boolean; reason?: string } | undefined;
			assert.equal(third?.block, true);
			assert.match(third?.reason ?? "", /loop breaker/i);
		},
	);
});

test("subagent auto-mounts cache-stable role baseline skills and rejects disable-model-invocation skills", async () => {
	await withTempAgentDir(async (dir) => {
		const spawner = createFakeRpcSpawner();
		const host = createTestHost({ spawnRpc: spawner.spawnRpc });
		await host.fire("session_start");

		// Reject user-only skills
		await assert.rejects(
			() => host.call("subagent", { task: "bad", role: "coder", skills: ["to-spec"] }),
			/user-only|disable-model-invocation/i,
		);
		await assert.rejects(
			() => host.call("subagent", { task: "bad path", role: "coder", skills: ["skills/implement/SKILL.md"] }),
			/user-only|disable-model-invocation/i,
		);
		await assert.rejects(
			() => host.call("subagent", { task: "traversal", role: "coder", skills: ["skills/commit/../to-spec/SKILL.md"] }),
			/user-only|disable-model-invocation/i,
		);
		await assert.rejects(
			() => host.call("subagent", { task: "bare skills dir", role: "coder", skills: ["skills"] }),
			/user-only|disable-model-invocation/i,
		);
		await assert.rejects(
			() => host.call("subagent", { task: "dot skills dir", role: "coder", skills: ["./skills/"] }),
			/user-only|disable-model-invocation/i,
		);

		// Custom skill in temp dir
		const customSkill = path.join(dir, "custom-skill", "SKILL.md");
		await mkdir(path.dirname(customSkill), { recursive: true });
		await writeFile(customSkill, "---\nname: custom-skill\ndescription: test\n---\n", "utf8");

		// Coder mounts tdd, commit, prove-it-works FIRST, deduplicating explicit skills
		const res = await host.call("subagent", {
			task: "build feature",
			role: "coder",
			skills: ["skills/commit/SKILL.md", customSkill],
		});
		const run = res.details as RunRecord & { skills?: string[] };
		const skillNames = (run.skills ?? []).map((s) => path.basename(path.dirname(s)));
		assert.deepEqual(skillNames, ["tdd", "commit", "prove-it-works", "custom-skill"]);

		// Reviewer mounts review-change; security-reviewer mounts interrogate
		const rev = (await host.call("subagent", { task: "rev", role: "reviewer" })).details as RunRecord;
		assert.deepEqual(
			(rev.skills ?? []).map((s) => path.basename(path.dirname(s))),
			["review-change"],
		);
		const sec = (await host.call("subagent", { task: "sec", role: "security-reviewer" })).details as RunRecord;
		assert.deepEqual(
			(sec.skills ?? []).map((s) => path.basename(path.dirname(s))),
			["interrogate"],
		);

		await host.fire("session_shutdown");
	});
});

test("rpc-supervisor sends wrap-up steer at maxTurns - 3 and aborts when maxTurns is exceeded", async () => {
	await withTempAgentDir(async (runDir) => {
		const spawner = createFakeRpcSpawner();
		let settledPayload: Record<string, unknown> | undefined;

		const handle = startRpcWorker({
			runId: "run-max-turns",
			runDir,
			command: "pi",
			args: ["--mode", "rpc"],
			cwd: process.cwd(),
			env: {},
			initialPrompt: "work",
			maxTurns: 5,
			spawnRpc: spawner.spawnRpc,
			onSettled: (payload) => {
				settledPayload = payload as unknown as Record<string, unknown>;
			},
		});

		await waitFor(() => spawner.spawned.length === 1);
		const child = spawner.spawned[0]!.child;
		await waitFor(() => child.commands.some((c) => c.type === "prompt"));

		// Turn 1
		child.emitRecord({ type: "turn_start" });
		assert.equal(child.commands.filter((c) => c.type === "steer").length, 0);

		// Turn 2 (maxTurns - 3 = 2) -> triggers wrap-up steer once
		child.emitRecord({ type: "turn_start" });
		await waitFor(() => child.commands.filter((c) => c.type === "steer").length === 1);
		const steerCmd = child.commands.find((c) => c.type === "steer")!;
		assert.match(String(steerCmd.message), /3 turns remain|maxTurns/i);

		// Turns 3, 4, 5 -> no extra steer, no abort yet
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({
			type: "message_end",
			message: { role: "assistant", content: [{ type: "text", text: "partial progress here" }] },
		});
		assert.equal(child.commands.filter((c) => c.type === "steer").length, 1);
		assert.equal(child.commands.filter((c) => c.type === "abort").length, 0);

		// Turn 6 (maxTurns + 1) -> triggers abort
		child.emitRecord({ type: "turn_start" });
		await waitFor(() => child.commands.filter((c) => c.type === "abort").length === 1);
		child.emitRecord({ type: "agent_settled", aborted: true });

		await waitFor(() => settledPayload !== undefined);
		assert.equal(settledPayload?.status, "failed");
		assert.equal(settledPayload?.output, "partial progress here");
		assert.match(String(settledPayload?.error ?? ""), /maxTurns/i);
		assert.equal(handle.alive, true);
		child.exitWith(0);
	});
});

test("launchRun scrubs inherited PI_SUBAGENT_CAPABILITIES and PI_SUBAGENT_ROLE when run omits them", async () => {
	await withEnv(
		{
			PI_SUBAGENT_CAPABILITIES: "git:push,system:sudo",
			PI_SUBAGENT_ROLE: "coder",
		},
		async () => {
			await withTempAgentDir(async () => {
				const spawner = createFakeRpcSpawner();
				const host = createTestHost({ spawnRpc: spawner.spawnRpc });
				await host.fire("session_start");

				await host.call("subagent", { task: "unprivileged child" });
				await waitFor(() => spawner.spawned.length === 1);
				const childEnv = spawner.spawned[0]!.options.env;
				assert.equal(childEnv.PI_SUBAGENT_CAPABILITIES, undefined);
				assert.equal(childEnv.PI_SUBAGENT_ROLE, undefined);

				await host.fire("session_shutdown");
			});
		},
	);
});
