// Failure detection: every way an RPC subagent run can fail or exit before
// settling, and the terminal guard that prevents a late exit from overwriting
// a cancel.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { type RunRecord } from "../index.ts";
import { waitFor } from "./helpers.ts";
import { withHarness } from "./lifecycle-harness.ts";

test("an RPC child exiting before settling fails the run with exit details", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "dies early" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);
		child.emitStderr("boom on stderr\n");
		child.exitWith(1);

		await waitFor(async () => (await h.readRuns())[0]?.status === "failed");
		const failed = (await h.readRuns())[0];
		assert.equal(failed.id, run.id);
		assert.match(failed.error ?? "", /Subagent RPC process exited before settling \(code=1/);
		assert.match(failed.error ?? "", /boom on stderr/);
		assert.ok(failed.finishedAt);
	});
});

test("an RPC child exiting cleanly (code 0) without settling still fails the run", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "exits 0 silently" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);
		child.exitWith(0);

		await waitFor(async () => (await h.readRuns())[0]?.status === "failed");
		const failed = (await h.readRuns())[0];
		assert.match(failed.error ?? "", /exited before settling \(code=0/);
	});
});

test("an RPC child killed by a signal records the signal in the failure error", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "killed by sigkill" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);
		child.exitWith(null, "SIGKILL");

		await waitFor(async () => (await h.readRuns())[0]?.status === "failed");
		const failed = (await h.readRuns())[0];
		assert.match(failed.error ?? "", /signal=SIGKILL/);
	});
});

test("an RPC child settling with stopReason error fails the run and preserves the error", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "provider failure" })).details as unknown as RunRecord;
		await h.failRun(run, { error: "rate limit exceeded", stopReason: "error" });

		const failed = (await h.readRuns())[0];
		assert.equal(failed.status, "failed");
		assert.match(failed.error ?? "", /rate limit exceeded/);
	});
});

test("a cancel that lands before or during child exit is not overwritten by failed", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "cancelled mid-exit" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);

		await h.call("subagent_cancel", { id: run.id });
		await waitFor(async () => (await h.readRuns())[0]?.status === "cancelled");

		child.exitWith(1);
		await new Promise((resolve) => setTimeout(resolve, 150));

		const settled = (await h.readRuns())[0];
		assert.equal(settled.status, "cancelled", "a late exit must not overwrite a cancel with a failure");
		assert.equal(settled.error, undefined);
	});
});

test("an interrupted run fails when its RPC child exits unexpectedly", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "interrupted then dies" })).details as unknown as RunRecord;
		const child = await h.waitForChild(run.id);
		child.on("command", (cmd: Record<string, unknown>) => {
			if (cmd.type === "abort") child.emitRecord({ type: "agent_settled", aborted: true });
		});

		await h.call("subagent_interrupt", { id: run.id });
		await waitFor(async () => (await h.readRuns())[0]?.status === "interrupted");

		child.exitWith(1);
		await waitFor(async () => (await h.readRuns())[0]?.status === "failed");
		const failed = (await h.readRuns())[0];
		assert.match(failed.error ?? "", /exited before settling/);
		assert.ok(failed.finishedAt);
	});
});

// --- Reviewer concurrency cap -----------------------------------------------

const dispatchReviewer = async (h: Awaited<ReturnType<typeof withHarness>>[0], task: string): Promise<RunRecord> =>
	(await h.call("subagent", { task, role: "reviewer" })).details as unknown as RunRecord;

test("reviewer runs are capped while non-reviewer runs are not blocked by the reviewer cap", async () => {
	await withHarness({ reviewerMaxConcurrent: "2" }, async (h) => {
		const r1 = await dispatchReviewer(h, "review one");
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === r1.id)?.status === "running");
		const r2 = await dispatchReviewer(h, "review two");
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === r2.id)?.status === "running");

		const r3 = await dispatchReviewer(h, "review three");
		assert.equal(
			(await h.readRuns()).find((r) => r.id === r3.id)?.status,
			"queued",
			"a third reviewer stays queued while two reviewer slots are held",
		);

		// A coder dispatch is NOT subject to the reviewer cap and must not be
		// blocked behind the queued reviewer.
		const coder = (await h.call("subagent", { task: "implement", role: "coder" })).details as unknown as RunRecord;
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === coder.id)?.status === "running");
		assert.equal(
			(await h.readRuns()).find((r) => r.id === r3.id)?.status,
			"queued",
			"the over-cap reviewer stays queued even while a coder is admitted",
		);

		// Once a reviewer settles, its slot frees and the queued reviewer is admitted.
		await h.completeRun(r1);
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === r3.id)?.status === "running");
	});
});

test("the reviewer cap does not limit non-reviewer roles", async () => {
	await withHarness({ reviewerMaxConcurrent: "1" }, async (h) => {
		const c1 = (await h.call("subagent", { task: "work one", role: "coder" })).details as unknown as RunRecord;
		const c2 = (await h.call("subagent", { task: "work two", role: "explore" })).details as unknown as RunRecord;
		await waitFor(async () => (await h.readRuns()).find((r) => r.id === c2.id)?.status === "running");
		assert.equal(
			(await h.readRuns()).find((r) => r.id === c1.id)?.status,
			"running",
			"coder and explore runs ignore the reviewer cap",
		);
	});
});

// --- Rate-limit auto-resume --------------------------------------------------

// NOTE on honesty: the fake harness resumes instantly, so strict one-in-flight-
// at-a-time ordering cannot be observed through runs.json. What IS asserted is
// that every rate-limited reviewer attempt resumes exactly once, no generation
// three appears, and the persisted flag blocks repeats.

// The fake child reports a session file path but never creates it on disk;
// `subagent_resume` refuses a missing transcript, so the auto-resume tests
// materialize the reported file at spawn time (same as a real child would).
const materializeSessionFile = (options: { args: string[] }): void => {
	const sessIdx = options.args.indexOf("--session");
	const dirIdx = options.args.indexOf("--session-dir");
	const sidIdx = options.args.indexOf("--session-id");
	const runId = sidIdx !== -1 ? options.args[sidIdx + 1] : undefined;
	const sessionFile =
		sessIdx !== -1
			? options.args[sessIdx + 1]!
			: dirIdx !== -1 && runId
				? path.join(options.args[dirIdx + 1]!, `2026-01-01T00-00-00-000Z_${runId}.jsonl`)
				: "/tmp/fake-session.jsonl";
	mkdirSync(path.dirname(sessionFile), { recursive: true });
	writeFileSync(sessionFile, "", { flag: "a" });
};

test("a rate-limited reviewer run gets exactly one auto-resumed successor", async () => {
	await withHarness({ sessionManager: "liveBranch", onSpawnRpc: materializeSessionFile }, async (h) => {
		const run = await dispatchReviewer(h, "review the diff");
		await h.failRun(run, { error: "rate limit exceeded", stopReason: "error" });

		await waitFor(async () => (await h.readRuns()).length === 2);
		const runs = await h.readRuns();
		const successor = runs.find((r) => r.resumeOf === run.id);
		assert.ok(successor, "a successor attempt is launched automatically");
		assert.equal(
			successor.task,
			"You hit a provider rate limit. Continue your review and emit your final report with honest statuses now.",
		);
		assert.equal(runs.find((r) => r.id === run.id)?.autoResumeAttempted, true, "the flag is persisted");

		// Exactly one: after a grace period, no third run appeared.
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal((await h.readRuns()).length, 2);

		// The successor failing the same way must NOT loop into another resume:
		// the inherited autoResumeAttempted flag forbids it.
		await h.failRun(successor, { error: "HTTP 429: too many requests", stopReason: "error" });
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal((await h.readRuns()).length, 2, "the inherited flag prevents a second auto-resume");
	});
});

test("a reviewer failed with a non-rate-limit error gets no auto-resume", async () => {
	await withHarness({ sessionManager: "liveBranch" }, async (h) => {
		const run = await dispatchReviewer(h, "review the diff");
		await h.failRun(run, { error: "assertion failed: expected 2 files", stopReason: "error" });
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal((await h.readRuns()).length, 1, "no successor for an unrelated failure");
	});
});

test("a non-reviewer run rate-limited gets no auto-resume", async () => {
	await withHarness({ sessionManager: "liveBranch" }, async (h) => {
		const run = (await h.call("subagent", { task: "implement", role: "coder" })).details as unknown as RunRecord;
		await h.failRun(run, { error: "rate limit exceeded", stopReason: "error" });
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal((await h.readRuns()).length, 1, "only reviewer roles auto-resume");
	});
});

test("two rate-limited reviewers each get exactly one auto-resume (no third generation)", async () => {
	await withHarness({ sessionManager: "liveBranch", onSpawnRpc: materializeSessionFile }, async (h) => {
		const a = await dispatchReviewer(h, "review a");
		const b = await dispatchReviewer(h, "review b");
		await h.failRun(a, { error: "HTTP 429: too many requests", stopReason: "error" });
		await h.failRun(b, { error: "rate limit hit again", stopReason: "error" });

		await waitFor(async () => (await h.readRuns()).filter((r) => r.resumeOf === a.id || r.resumeOf === b.id).length === 2);
		await new Promise((resolve) => setTimeout(resolve, 250));
		const runs = await h.readRuns();
		assert.equal(runs.length, 4, "each failed reviewer resumed once, nothing more");
		assert.equal(runs.filter((r) => r.resumeOf !== undefined).length, 2);
	});
});

test("unexpected exit drains the queue so a waiting run can start", async () => {
	await withHarness({ maxConcurrent: "1" }, async (h) => {
		const first = (await h.call("subagent", { task: "crashes" })).details as unknown as RunRecord;
		const queued = (await h.call("subagent", { task: "waiting in queue" })).details as unknown as RunRecord;
		assert.equal(queued.status, "queued");

		const child = await h.waitForChild(first.id);
		child.exitWith(1);

		await waitFor(async () => (await h.readRuns()).find((r) => r.id === queued.id)?.status === "running");
	});
});
