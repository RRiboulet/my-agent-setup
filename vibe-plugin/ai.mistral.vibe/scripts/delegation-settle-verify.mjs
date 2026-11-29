#!/usr/bin/env node
// delegation-settle-verify: post_agent on the main session (R10). When
// verification.command is configured, it runs the command in the project cwd
// at each settle; on success it writes a timestamped verify marker into
// PLUGIN_DATA (consumed by delegation-commit-gate) and passes silently, on
// failure it denies with the output tail — Vibe's shared 3-denials-per-turn
// budget for post_agent is the attemptCap analog. Not configured → silent.
// Fails open on hook errors (a crash lets the turn settle), which is recorded
// as a once-per-session degradation notice naming this guardrail (spec R5);
// a failing verification command is not a hook error and does deny.
import { spawnSync } from "node:child_process";
import { loadConfig } from "./lib/config.mjs";
import { allow, cwdOf, deny, isSubagent, note, readStdinJson, rootIdOf } from "./lib/hookio.mjs";
import { guardedSessionState, recordDegradation } from "./lib/state.mjs";

/** Guardrail id for the R5 fail-open degradation notice. */
const GUARDRAIL = "settle-verify";

const TAIL_BYTES = 2_000;

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open — but record and surface the degradation once per session (R5);
	// the turn still settles
	const notice = recordDegradation(rootIdOf(payload), payload.turn_id ?? null, GUARDRAIL);
	if (notice) note(notice);
}
allow();

function main(payload) {
	if (isSubagent(payload)) return;
	if (payload.hook_event_name !== "post_agent") return;
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	const verification = config.verification;
	if (!verification) return;

	const result = spawnSync("/bin/sh", ["-c", verification.command], {
		cwd,
		encoding: "utf8",
		timeout: verification.timeoutMs,
		maxBuffer: 8 * 1024 * 1024,
	});
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	const tail = output.slice(-TAIL_BYTES).trim();
	const timedOut = Boolean(result.error && (result.error.code === "ETIMEDOUT" || result.signal === "SIGTERM"));

	if (!result.error && result.status === 0) {
		const { notice } = guardedSessionState(rootIdOf(payload), payload.turn_id ?? null, GUARDRAIL, (state) => {
			state.verifyMarkerAt = Date.now();
		});
		if (notice) note(notice);
		return; // silent pass
	}

	const how = timedOut
		? `timed out after ${verification.timeoutMs} ms`
		: `exited ${result.status ?? "with an error"}${result.error ? ` (${result.error.message})` : ""}`;
	deny(
		`Settlement verification failed: \`${verification.command}\` ${how}.` +
			(tail ? ` Output tail:\n${tail}` : " (no output)") +
			" Fix the failure and let the turn settle again.",
	);
}
