#!/usr/bin/env node
// delegation-loop-breaker: pre_tool on every tool call (R7). The
// (repeatLimit+1)-th identical call (same tool + same canonical input) inside
// the last `window` calls is denied, at most maxBlocksPerTurn denials per turn
// — pi's loop-breaker thresholds (3 within 40, 1 block/turn). The window and
// the per-turn block count live in PLUGIN_DATA keyed by session/turn; the
// breaker is separate from the settle budget. `loopBreaker.repeatLimit: 0`
// disables it. Fails open on any error, which is recorded as a once-per-session
// degradation notice naming this guardrail (spec R5).
import { loadConfig } from "./lib/config.mjs";
import { allow, cwdOf, deny, isSubagent, note, readStdinJson } from "./lib/hookio.mjs";
import { guardedSessionState, recordDegradation } from "./lib/state.mjs";

/** Guardrail id for the R5 fail-open degradation notice. */
const GUARDRAIL = "loop-breaker";

/** Stable stringify (sorted keys) so equal inputs hash to equal signatures. */
function canonical(value) {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open — but record and surface the degradation once per session (R5)
	const notice = recordDegradation(String(payload.session_id ?? "unknown"), payload.turn_id ?? null, GUARDRAIL);
	if (notice) note(notice);
}
allow();

function main(payload) {
	if (payload.hook_event_name !== "pre_tool") return;
	if (isSubagent(payload)) return; // children are never loop-blocked (pi parity)
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	const { repeatLimit, window, maxBlocksPerTurn } = config.loopBreaker;
	if (repeatLimit <= 0) return; // disabled

	const sessionId = String(payload.session_id ?? "unknown");
	const turnId = payload.turn_id ?? null;
	const tool = String(payload.tool_name ?? "");
	const signature = `${tool} ${canonical(payload.tool_input ?? null)}`;

	const { result: decision, notice } = guardedSessionState(sessionId, turnId, GUARDRAIL, (state, turn) => {
		const calls = Array.isArray(state.loopCalls) ? state.loopCalls : [];
		const identical = calls.filter((entry) => entry === signature).length + 1; // including this call
		// Record the call either way; the window is a sliding budget.
		calls.push(signature);
		while (calls.length > window) calls.shift();
		state.loopCalls = calls;
		if (identical > repeatLimit && turn.loopBlocks < maxBlocksPerTurn) {
			turn.loopBlocks += 1;
			return {
				action: "deny",
				reason:
					`Loop breaker: this is the ${identical}th identical call to \`${tool.split(".").pop()}\` within the last ${window} tool calls ` +
					`(limit ${repeatLimit}). Change the input or delegate; repeating the same call will not make progress.`,
			};
		}
		return { action: "allow" };
	});

	if (notice) note(notice); // R5: once per session; the call still proceeds

	if (decision && decision.action === "deny") deny(decision.reason);
}
