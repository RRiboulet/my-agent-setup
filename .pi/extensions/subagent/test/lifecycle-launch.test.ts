// Launch, queueing and the parent's management tools: `subagent` itself,
// `subagent_status` (list, one run, the pane budget), `subagent_cancel` and
// `subagent_clean`.
//
// This is the front door of the extension and the only surface a model can
// reach without a live run, so the assertions are about what the tool says and
// what tmux command it produced. The two harness self-checks stay here because
// they guard the fake this whole directory drives: a harness that quietly
// exercised the child branch, or that answered a pane call with a version
// string, would make every other file's green meaningless.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createSubagentExtension, type RunRecord } from "../index.ts";
import { LIST_DETAIL_BUDGET } from "../listview.ts";
import { ORCHESTRATION_EVENTS, type RunSettledPayload } from "../../orchestrator/events.ts";
import { createFakeHost } from "./fake-pi.ts";
import { waitFor, withEnv, withTempAgentDir } from "./helpers.ts";
import { createHarness, withHarness } from "./lifecycle-harness.ts";

test("the harness exercises the parent branch even inside a pi subagent child", async () => {
	// This guards the harness, not the extension: createHarness clears
	// PI_TMUX_SUBAGENT_CHILD, which the extension factory branches on. Without
	// that, every test would silently register the child reporter instead of the
	// parent tools. Re-run the suite with PI_TMUX_SUBAGENT_CHILD=1 in the ambient
	// environment to check this holds.
	await withEnv(
		{ PI_TMUX_SUBAGENT_CHILD: "1", PI_TMUX_SUBAGENT_RESULT: "/tmp/should-not-be-used.jsonl" },
		async () => {
			await withTempAgentDir(async () => {
				const harness = await createHarness();
				try {
					assert.ok(harness.tools.has("subagent"), "parent tools are registered");
					assert.ok(harness.tools.has("subagent_status"), "parent tools are registered");
				} finally {
					await harness.shutdown();
				}
			});
		},
	);
});

test("subagent launches a child via RPC and returns immediately", async () => {
	await withHarness(undefined, async (h) => {
		const { text, details } = await h.call("subagent", { task: "Do the thing" });
		const run = details as unknown as RunRecord;

		assert.match(text, new RegExp(`Subagent ${run.id} started\\.`));
		assert.ok(text.includes("Model: dbx/parent/model (medium)"));
		assert.ok(text.includes(`pi --attach-subagent '${run.id}'`));

		assert.equal(h.spawnedRpc.length, 1, "an RPC worker is spawned");
		const spawned = h.spawnedRpc[0]!;
		assert.ok(spawned.options.args.includes("--mode") && spawned.options.args.includes("rpc"));
		assert.ok(spawned.options.args.includes("--provider"));
		assert.equal(spawned.options.env.PI_ORCHESTRATOR_ROLE, "worker");

		const runs = await h.readRuns();
		assert.equal(runs.length, 1);
		assert.equal(runs[0].status, "running");
		assert.equal(runs[0].task, "Do the thing");
	});
});

test("subagent rejects an empty task and a missing cwd", async () => {
	await withHarness(undefined, async (h) => {
		await assert.rejects(() => h.call("subagent", { task: "   " }), /must not be empty/);
		await assert.rejects(() => h.call("subagent", { task: "x", cwd: "/definitely/not/here" }), /does not exist/);
	});
});

test("runs beyond the concurrency cap are queued and start when a slot frees", async () => {
	await withHarness({ maxConcurrent: "1" }, async (h) => {
		const first = (await h.call("subagent", { task: "first" })).details as unknown as RunRecord;
		const second = (await h.call("subagent", { task: "second" })).details as unknown as RunRecord;

		const runs = await h.readRuns();
		assert.equal(runs.find((run) => run.id === first.id)?.status, "running");
		assert.equal(runs.find((run) => run.id === second.id)?.status, "queued");

		await h.call("subagent_cancel", { id: first.id });
		await waitFor(async () => (await h.readRuns()).find((run) => run.id === second.id)?.status === "running");
	});
});

test("subagent_cancel kills the tmux session and is idempotent once terminal", async () => {
	await withHarness(undefined, async (h) => {
		const run = (await h.call("subagent", { task: "cancel me" })).details as unknown as RunRecord;
		const killed = await h.call("subagent_cancel", { id: run.id });
		assert.match(killed.text, new RegExp(`Subagent ${run.id} cancelled`));
		assert.equal(h.rpcChildren.get(run.id)?.killed, true, "the RPC worker is killed");

		// Cancellation is terminal for a parked parent too, so it publishes the same
		// in-process settlement event a finished run does — once.
		const settled = h.events.filter(
			(event) => event.channel === ORCHESTRATION_EVENTS.runSettled && (event.data as RunSettledPayload).runId === run.id,
		);
		assert.equal(settled.length, 1, "one terminal event per run id");
		assert.equal((settled[0]!.data as RunSettledPayload).status, "cancelled");

		const again = await h.call("subagent_cancel", { id: run.id });
		assert.match(again.text, /already cancelled/);
		await assert.rejects(() => h.call("subagent_cancel", { id: "no-such-run" }), /Unknown subagent run/);
		const after = h.events.filter(
			(event) => event.channel === ORCHESTRATION_EVENTS.runSettled && (event.data as RunSettledPayload).runId === run.id,
		);
		assert.equal(after.length, 1, "a repeated cancel does not publish a second terminal event");
	});
});

test("subagent_status lists runs and inspects one", async () => {
	await withHarness(undefined, async (h) => {
		const empty = await h.call("subagent_status", {});
		assert.match(empty.text, /No subagent runs/);

		const run = (await h.call("subagent", { task: "inspect me" })).details as unknown as RunRecord;
		const listed = await h.call("subagent_status", {});
		assert.ok(listed.text.includes(run.id));
		assert.ok(listed.text.includes("inspect me"));

		const inspected = await h.call("subagent_status", { id: run.id });
		assert.ok(inspected.text.includes(`model: dbx/parent/model (medium)`));
		await assert.rejects(() => h.call("subagent_status", { id: "nope" }), /Unknown subagent run/);
	});
});

test("the list view caps its pane output across the whole list", async () => {
	// Local patch 16. Polling this tool is the only way to collect a result, so the
	// list is a per-turn cost. It used to carry PANE_PREVIEW_LINES for EVERY live
	// run; now the pane budget is on the LIST, and the runs outside it get one line.
	await withHarness(undefined, async (h) => {
		const ids: string[] = [];
		for (let index = 0; index < 4; index += 1) {
			const run = (await h.call("subagent", { task: `bounded ${index}` })).details as unknown as RunRecord;
			ids.push(run.id);
		}
		await waitFor(async () => (await h.readRuns()).filter((run) => run.status === "running").length === 4);

		const listed = await h.call("subagent_status", {});
		for (const id of ids) assert.ok(listed.text.includes(id), `every run is listed: ${id}`);
		assert.equal(listed.text.split("task: bounded").length - 1, 2);

		const compact = await h.call("subagent_status", { compact: true });
		assert.ok(!compact.text.includes("task: bounded"), `compact carries no detail block: ${compact.text}`);
		assert.equal(
			compact.text.split("\n").filter((line) => line.trim().length > 0).length,
			4,
			`compact is one line per run, so every run appears exactly once: ${compact.text}`,
		);
		// A run that did not earn a block is still legible: id, status, then usage.
		assert.match(compact.text, new RegExp(`${ids[0]}  running`));
	});
});

test("include_output says which finished outputs the budget left out", async () => {
	// The list's budget caps the detail blocks, and the output lives inside one. A
	// bound that withholds an answer silently is worse than an expensive list: a
	// model that cannot tell "left out" from "there is none" will not go and ask.
	await withHarness(undefined, async (h) => {
		const ids: string[] = [];
		for (let index = 0; index < 3; index += 1) {
			const run = (await h.call("subagent", { task: `answer ${index}` })).details as unknown as RunRecord;
			ids.push(run.id);
			await h.completeRun(run, { output: `ANSWER-${index}` });
		}

		const listed = await h.call("subagent_status", { include_output: true });
		assert.equal(listed.text.split("ANSWER-").length - 1, 1, `one answer fits the budget: ${listed.text}`);
		assert.match(listed.text, /2 finished run\(s\) have output that this list's detail budget left out/);
		assert.match(listed.text, /subagent_status\(\{ id \}\)/, "and it says how to get the rest");

		// Each one is still reachable by id, which is the point of the note.
		for (const [index, id] of ids.entries()) {
			const inspected = await h.call("subagent_status", { id });
			assert.ok(inspected.text.includes(`ANSWER-${index}`), `${id} still has its answer`);
		}
	});
});

test("subagent_clean reaps finished runs but leaves active ones alone", async () => {
	await withHarness(undefined, async (h) => {
		const done = (await h.call("subagent", { task: "finishes" })).details as unknown as RunRecord;
		const active = (await h.call("subagent", { task: "still going" })).details as unknown as RunRecord;
		await h.completeRun(done, { output: "ok" });

		const cleaned = await h.call("subagent_clean", {});
		assert.match(cleaned.text, /Cleaned 1 settled run\(s\), deleted 0 run dir\(s\), skipped 1/);

		const stillThere = (await h.readRuns()).find((run) => run.id === active.id);
		assert.equal(stillThere?.status, "running");
	});
});

test("the single-run status path always returns the output, finished or not", async () => {
	// `subagent_wait` is the blocking path now; `subagent_status({ id })` still has
	// to be the right call for collecting a single finished run, with
	// include_output reserved for the list view where many answers would otherwise
	// arrive at once. `compact` is a list-view control for the same reason.
	await withHarness(undefined, async (h) => {
		const live = (await h.call("subagent", { task: "collect me" })).details as unknown as RunRecord;
		await h.waitForChild(live.id);
		await h.completeRun(live, { output: "THE-ACTUAL-OUTPUT" });

		const withoutOutput = await h.call("subagent_status", { id: live.id, include_output: false });
		assert.ok(withoutOutput.text.includes("THE-ACTUAL-OUTPUT"), `the default call must return the answer: ${withoutOutput.text}`);
		assert.match(withoutOutput.text, /completed/);

		// A list-view flag must never reach the collection path.
		const compactInspect = await h.call("subagent_status", { id: live.id, compact: true });
		assert.ok(compactInspect.text.includes("THE-ACTUAL-OUTPUT"), `compact does not apply to an id: ${compactInspect.text}`);
	});
});

test("drainQueue launches up to maxConcurrent queued runs concurrently without exceeding cap", async () => {
	await withTempAgentDir(async () => {
		const seed = await createHarness({ maxConcurrent: "1" });
		try {
			await seed.call("subagent", { task: "already running" });
			await seed.call("subagent", { task: "queued 1" });
			await seed.call("subagent", { task: "queued 2" });
			await seed.call("subagent", { task: "queued 3" });
		} finally {
			await seed.shutdown();
		}

		const reloaded = await createHarness({ maxConcurrent: "3" });
		try {
			await reloaded.call("subagent", { task: "reentrant extra" });
			const status = await reloaded.call("subagent_status", {});
			const runs = (status.details as { runs: RunRecord[] }).runs;
			assert.equal(runs.filter((r) => r.status === "running").length, 3, "exactly maxConcurrent (3) runs may be active");
			assert.equal(runs.filter((r) => r.status === "queued").length, 1, "remaining 1 run stays queued after shutdown-killed run transitions to failed");
		} finally {
			await reloaded.shutdown();
		}
	});
});
