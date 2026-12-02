import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { startRpcWorker, type RpcSettledPayload } from "../rpc-supervisor.ts";
import { createFakeRpcSpawner } from "./rpc-harness.ts";
import { waitFor } from "./helpers.ts";

test("rpc-supervisor checks maxTurns ceiling on turn_end when tool calls remain", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "rpc-max-turns-"));
	try {
		const { spawnRpc, spawned } = createFakeRpcSpawner();
		let settledPayload: RpcSettledPayload | undefined;
		startRpcWorker({
			runId: "run-maxturns",
			runDir: dir,
			command: "pi",
			args: ["--mode", "rpc"],
			cwd: dir,
			env: {},
			initialPrompt: "go",
			maxTurns: 2,
			spawnRpc,
			onSettled: (payload) => {
				settledPayload = payload;
			},
		});
		await waitFor(() => spawned.length === 1 && spawned[0]!.child.commands.length >= 2);
		const child = spawned[0]!.child;

		child.emitRecord({ type: "turn_start" });
		child.emitRecord({ type: "turn_end", toolResults: [] });
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({
			type: "turn_end",
			message: { role: "assistant", stopReason: "toolUse", content: [] },
			toolResults: [{ toolCallId: "t1" }],
		});

		await waitFor(() => child.commands.some((c) => c.type === "abort"));
		child.emitRecord({ type: "agent_settled", aborted: true });
		await waitFor(() => settledPayload !== undefined);
		assert.equal(settledPayload?.status, "failed");
		assert.match(settledPayload?.error ?? "", /maxTurns ceiling \(2 turns\)/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("rpc-supervisor accumulates usage across turns and counts edits[] / oldText / powershell with caps", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "rpc-usage-activity-"));
	try {
		const { spawnRpc, spawned } = createFakeRpcSpawner();
		let settledPayload: RpcSettledPayload | undefined;
		const snapshots: number[] = [];
		startRpcWorker({
			runId: "run-usage",
			runDir: dir,
			command: "pi",
			args: ["--mode", "rpc"],
			cwd: dir,
			env: {},
			initialPrompt: "go",
			spawnRpc,
			onSnapshot: (snap) => {
				if (snap.usage) snapshots.push(snap.usage.totalTokens);
			},
			onSettled: (payload) => {
				settledPayload = payload;
			},
		});
		await waitFor(() => spawned.length === 1 && spawned[0]!.child.commands.length >= 2);
		const child = spawned[0]!.child;

		// Turn 1
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "step 1" }],
				usage: { input: 100, output: 20, totalTokens: 120, cost: { total: 0.01 } },
			},
		});

		// Turn 2: message_update delta preview should add on top of turn 1
		child.emitRecord({ type: "turn_start" });
		child.emitRecord({
			type: "message_update",
			usage: { input: 50, output: 10, totalTokens: 60, cost: { total: 0.005 } },
		});
		child.emitRecord({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "step 2" }],
				usage: { input: 80, output: 30, totalTokens: 110, cost: { total: 0.02 } },
			},
		});

		// Edit with edits[] and oldText deletion
		child.emitRecord({
			type: "tool_execution_start",
			toolCallId: "e1",
			toolName: "edit",
			args: {
				path: "foo.ts",
				edits: [
					{ oldText: "a\nb\nc", newText: "x" },
					{ oldText: "d", newText: "y\nz" },
				],
			},
		});
		child.emitRecord({ type: "tool_execution_end", toolCallId: "e1", toolName: "edit", isError: false });

		// Powershell commands > 50 and > 200 chars
		for (let i = 0; i < 55; i++) {
			const cmd = `Write-Output ${i} ` + "x".repeat(220);
			child.emitRecord({ type: "tool_execution_start", toolCallId: `ps-${i}`, toolName: "powershell", args: { command: cmd } });
			child.emitRecord({ type: "tool_execution_end", toolCallId: `ps-${i}`, toolName: "powershell", isError: false });
		}

		child.emitRecord({ type: "agent_settled", aborted: false });
		await waitFor(() => settledPayload !== undefined);

		assert.ok(snapshots.includes(180), `expected message_update preview 120+60=180, got ${snapshots.join(",")}`);
		assert.equal(settledPayload?.usage?.totalTokens, 230, "usage accumulated across turns (120 + 110)");
		assert.equal(settledPayload?.usage?.input, 180);
		assert.equal(settledPayload?.usage?.output, 50);
		assert.ok(Math.abs((settledPayload?.usage?.cost ?? 0) - 0.03) < 1e-9);
		assert.equal(settledPayload?.activitySummary?.editedFiles[0]?.changedLines, 5, "3 + 2 lines across edits[]");
		assert.equal(settledPayload?.activitySummary?.passedCommands.length, 50, "passedCommands capped at 50");
		assert.equal(settledPayload?.activitySummary?.passedCommands[0]?.command.length, 200, "command capped at 200 chars");

		const streamRaw = await readFile(path.join(dir, "stream.jsonl"), "utf8");
		const seqs = streamRaw
			.trim()
			.split("\n")
			.map((l) => (JSON.parse(l) as { seq?: number }).seq);
		assert.ok(seqs.every((s, idx) => s === idx + 1), "stream.jsonl carries monotonic seq numbers");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("rpc-supervisor guards duplicate agent_settled so onSettled is invoked only once", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "rpc-dup-settled-"));
	try {
		const { spawnRpc, spawned } = createFakeRpcSpawner();
		let settledCount = 0;
		let lastPayload: RpcSettledPayload | undefined;
		startRpcWorker({
			runId: "run-dup-settled",
			runDir: dir,
			command: "pi",
			args: ["--mode", "rpc"],
			cwd: dir,
			env: {},
			initialPrompt: "go",
			spawnRpc,
			onSettled: (payload) => {
				settledCount += 1;
				lastPayload = payload;
			},
		});
		await waitFor(() => spawned.length === 1 && spawned[0]!.child.commands.length >= 2);
		const child = spawned[0]!.child;

		child.emitRecord({
			type: "agent_end",
			messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] }],
		});
		child.emitRecord({ type: "agent_settled", aborted: false });
		child.emitRecord({ type: "agent_settled", aborted: false });

		await waitFor(() => settledCount >= 1);
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(settledCount, 1);
		assert.equal(lastPayload?.status, "completed");
		assert.equal(lastPayload?.output, "done");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("rpc-supervisor clears stale lastAssistant and lastAgentError across interrupt and resume", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "rpc-stale-assistant-"));
	try {
		const { spawnRpc, spawned } = createFakeRpcSpawner();
		let interruptedCount = 0;
		let settledPayload: RpcSettledPayload | undefined;
		const handle = startRpcWorker({
			runId: "run-stale-assistant",
			runDir: dir,
			command: "pi",
			args: ["--mode", "rpc"],
			cwd: dir,
			env: {},
			initialPrompt: "first",
			spawnRpc,
			onInterrupted: () => {
				interruptedCount += 1;
			},
			onSettled: (payload) => {
				settledPayload = payload;
			},
		});
		await waitFor(() => spawned.length === 1 && spawned[0]!.child.commands.length >= 2);
		const child = spawned[0]!.child;

		// Pre-interrupt assistant error/output
		child.emitRecord({
			type: "agent_end",
			messages: [
				{
					role: "assistant",
					stopReason: "error",
					errorMessage: "pre-interrupt failure",
					content: [{ type: "text", text: "stale pre-interrupt text" }],
				},
			],
		});

		const interruptPromise = handle.interrupt();
		await waitFor(() => child.commands.some((c) => c.type === "abort"));
		child.emitRecord({ type: "agent_settled", aborted: true });
		await interruptPromise;
		await waitFor(() => interruptedCount === 1);

		// Resume with a new prompt, then settle without emitting a new assistant message
		await handle.prompt("resumed");
		child.emitRecord({ type: "agent_settled", aborted: false });

		await waitFor(() => settledPayload !== undefined);
		assert.equal(settledPayload?.status, "failed");
		assert.equal(settledPayload?.output, "");
		assert.equal(settledPayload?.error, "Subagent exited without an assistant response.");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
