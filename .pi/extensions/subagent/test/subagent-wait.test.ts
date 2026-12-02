import assert from "node:assert/strict";
import { test } from "node:test";

import { type RunRecord } from "../index.ts";
import { waitFor } from "./helpers.ts";
import { withHarness } from "./lifecycle-harness.ts";

test("subagent_wait claims deliveryState synchronously and suppresses duplicate subagent-result wakeups", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "claimed synchronously" })).details as unknown as RunRecord;
		await h.waitForChild(run.id);

		const waitPromise = h.call("subagent_wait", { id: run.id, timeoutMs: 10_000 });
		await waitFor(async () => {
			const status = await h.call("subagent_status", { id: run.id });
			const runs = status.details.runs as RunRecord[] | undefined;
			return runs?.[0]?.deliveryState === "wait_claimed";
		});

		await h.completeRun(run, { output: "done once" });
		const waited = await waitPromise;
		assert.equal(waited.details.timedOut, false);
		assert.match(waited.text, /done once/);

		const finalRun = (await h.readRuns()).find((r) => r.id === run.id);
		assert.equal(finalRun?.deliveryState, "consumed");
		assert.equal(h.messages.length, 0, "no duplicate subagent-result wakeup when wait claimed the run");
	});
});

test("aborted multi-id subagent_wait releases or notifies already-settled runs without stranding wait_claimed", async () => {
	await withHarness({ maxConcurrent: "2" }, async (h) => {
		const a = (await h.call("subagent", { task: "settles before abort" })).details as unknown as RunRecord;
		const b = (await h.call("subagent", { task: "stays running on abort" })).details as unknown as RunRecord;
		await h.waitForChild(a.id);
		await h.waitForChild(b.id);

		const ac = new AbortController();
		const waitPromise = h.call("subagent_wait", { ids: [a.id, b.id], timeoutMs: 10_000 }, ac.signal);

		await h.completeRun(a, { output: "a finished" });
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === a.id)?.status === "completed");
		assert.equal(h.messages.length, 0, "claimed run a did not notify while wait was active");

		ac.abort();
		await assert.rejects(waitPromise, /aborted/i);

		await waitFor(() => h.messages.length === 1);
		const runs = await h.readRuns();
		const runA = runs.find((r) => r.id === a.id);
		const runB = runs.find((r) => r.id === b.id);
		assert.equal(runA?.deliveryState, "consumed", "settled run a must not be stranded in wait_claimed");
		assert.equal(runB?.deliveryState, "unconsumed", "still-running run b must return to unconsumed");
	});
});

test("subagent_wait accepts timeoutMs > 600_000 and timeout output includes elapsed, turn, tool phase, and timeoutMs hint", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "long tool call" })).details as unknown as RunRecord;
		await h.waitForChild(run.id);

		await h.emitRpcEvent(run, { type: "turn_start" });
		await h.emitRpcEvent(run, { type: "turn_start" });
		await h.emitRpcEvent(run, {
			type: "tool_execution_start",
			toolCallId: "t-long",
			toolName: "bash",
			args: { command: "npm test" },
		});
		await waitFor(() => (h.renderWidget() ?? [])[0]?.includes("bash"));

		// Verify timeoutMs > 600_000 is accepted without capping down
		const ac = new AbortController();
		const longWait = h.call("subagent_wait", { id: run.id, timeoutMs: 900_000 }, ac.signal);
		ac.abort();
		await assert.rejects(longWait, /aborted/i);

		// Now trigger an immediate timeout to inspect the formatted timeout message
		const timedOut = await h.call("subagent_wait", { id: run.id, timeoutMs: 1 });
		assert.equal(timedOut.details.timedOut, true);
		assert.match(timedOut.text, /did not settle within 1ms/);
		assert.match(timedOut.text, /elapsed:\s*\d+[smh]/);
		assert.match(timedOut.text, /turn 2/);
		assert.match(timedOut.text, /phase:\s*active.*\(bash\)/);
		assert.match(timedOut.text, /timeoutMs:\s*1800000/);
	});
});
