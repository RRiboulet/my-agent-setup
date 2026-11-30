// Tests for delegation-loop-breaker.mjs (R7): the 4th identical tool call
// (same tool + same input) within a 40-call window is denied, at most 1 deny
// per turn; the window slides and different inputs never count. State lives in
// PLUGIN_DATA keyed by session/turn.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ENFORCE, allowed, denied, fixture, hook, runHook, script } from "./helpers.mjs";

const BREAKER = "delegation-loop-breaker.mjs";
const call = (n, extra = {}) => ({
	tool_name: "file_system.bash",
	tool_input: { command: "git status" },
	tool_call_id: `call_${n}`,
	...extra,
});

test("subagents are never loop-blocked (pi parity)", () => {
	const fx = fixture("loop-child", { config: ENFORCE });
	const child = { session_id: "sess-child", parent_session_id: "sess-main" };
	for (let i = 1; i <= 5; i += 1) {
		allowed(hook(fx, BREAKER, call(i, child)), `child call ${i} is allowed even past the limit`);
	}
});

test("three identical calls pass, the 4th is denied, the 5th is allowed (1 block/turn)", () => {
	const fx = fixture("loop", { config: ENFORCE });
	for (let i = 1; i <= 3; i += 1) allowed(hook(fx, BREAKER, call(i)), `call ${i}`);
	denied(hook(fx, BREAKER, call(4)), /4th identical call/);
	allowed(hook(fx, BREAKER, call(5)), "the per-turn block budget is spent");
});

test("different inputs never count as repeats", () => {
	const fx = fixture("distinct", { config: ENFORCE });
	for (let i = 1; i <= 6; i += 1) {
		allowed(hook(fx, BREAKER, { tool_name: "file_system.read_file", tool_input: { path: `f${i}.ts` } }));
	}
	allowed(hook(fx, BREAKER, { tool_name: "file_system.bash", tool_input: { command: "ls" } }));
	allowed(hook(fx, BREAKER, { tool_name: "file_system.bash", tool_input: { command: "ls -la" } }));
});

test("the window slides: old calls fall out of the 40-call budget", () => {
	const fx = fixture("window", { config: ENFORCE });
	// 39 filler calls, then 3 identical: the 4th identical is the 43rd call —
	// the fillers have slid out, so only the identical ones count.
	for (let i = 0; i < 39; i += 1) hook(fx, BREAKER, { tool_name: "file_system.read_file", tool_input: { path: `fill${i}` } });
	for (let i = 1; i <= 3; i += 1) allowed(hook(fx, BREAKER, call(i)));
	denied(hook(fx, BREAKER, call(4)), /within the last 40/);
});

test("the block budget resets on a new turn (the window persists)", () => {
	const fx = fixture("turn-reset", { config: ENFORCE });
	for (let i = 1; i <= 3; i += 1) hook(fx, BREAKER, call(i, { turn_id: "turn-1" }));
	denied(hook(fx, BREAKER, call(4, { turn_id: "turn-1" })), /4th identical/);
	allowed(hook(fx, BREAKER, call(5, { turn_id: "turn-1" })), "the per-turn block budget is spent");
	// new turn: the block count resets, but the identical calls stay in the window
	denied(hook(fx, BREAKER, call(6, { turn_id: "turn-2" })), /6th identical/);
	allowed(hook(fx, BREAKER, call(7, { turn_id: "turn-2" })), "one block per turn again");
});

test("thresholds come from the loopBreaker config block; repeatLimit 0 disables", () => {
	const fx = fixture("custom", { config: { loopBreaker: { repeatLimit: 1, window: 5, maxBlocksPerTurn: 2 } } });
	allowed(hook(fx, BREAKER, call(1)));
	denied(hook(fx, BREAKER, call(2)), /2th identical call/);
	denied(hook(fx, BREAKER, call(3)), /3th identical call/);
	allowed(hook(fx, BREAKER, call(4)), "maxBlocksPerTurn 2 is spent");

	const fxOff = fixture("disabled", { config: { loopBreaker: { repeatLimit: 0 } } });
	for (let i = 1; i <= 6; i += 1) allowed(hook(fxOff, BREAKER, call(i)));
});

test("state is per session: another session has its own window", () => {
	const fx = fixture("sessions", { config: ENFORCE });
	for (let i = 1; i <= 3; i += 1) hook(fx, BREAKER, call(i));
	allowed(hook(fx, BREAKER, call(1, { session_id: "sess-other" })), "a different session is not affected");
});

// --- R5: fail-open visibility ---------------------------------------------------

test("a hook internal error fails open AND emits exactly one session-level degradation notice naming the guardrail", () => {
	const fx = fixture("failopen", { config: ENFORCE });
	// A pathologically deep tool_input overflows the breaker's canonical()
	// signature stringify (RangeError) inside main(): the hook fails open.
	// The payload is built as a raw string because JSON.stringify cannot
	// serialize this depth in the test process itself.
	const deep = "[".repeat(10_000) + '"x"' + "]".repeat(10_000);
	const payload = (turnId) =>
		JSON.stringify({
			hook_event_name: "pre_tool",
			session_id: "sess-main",
			parent_session_id: null,
			turn_id: turnId,
			cwd: fx.cwd,
			tool_name: "file_system.bash",
			tool_input: null,
		}).replace('"tool_input":null', `"tool_input":${deep}`);
	const run = (turnId) => runHook(script(BREAKER), payload(turnId), { PLUGIN_DATA: fx.data, HOME: fx.home, __cwd: fx.cwd });

	// The call fails open — exit 0, no deny decision, the tool still runs — and
	// the first error surfaces one notice naming the degraded guardrail.
	const first = run("turn-1");
	assert.equal(first.status, 0, "fail-open: exit 0");
	assert.equal(first.json.decision, undefined, "fail-open: no deny decision, the call proceeds");
	assert.match(first.json.system_message, /fail-open/);
	assert.match(first.json.system_message, /loop breaker/, "the notice names the degraded guardrail");

	// The degradation is recorded in the PLUGIN_DATA session state…
	const state = JSON.parse(readFileSync(join(fx.data, "state", "sess-main.json"), "utf8"));
	assert.ok(state.degradations["loop-breaker"], "recorded in the session state");

	// …so a second error — even on a later turn, the record is session-level —
	// still fails open but emits no second notice.
	const second = run("turn-2");
	assert.equal(second.status, 0);
	assert.equal(second.stdout, "", "exactly one notice: the second error is silent");

	// A healthy run produces no notice.
	allowed(hook(fx, BREAKER, call(1)), "a healthy call is silent");
});
