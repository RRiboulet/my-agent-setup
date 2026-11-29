#!/usr/bin/env node
// delegation-context: pre_agent on the main session. In `enforce` mode it
// appends standing orchestrator instructions to each prompt, so the model
// dispatches subagents instead of burning turns on the tools the parent gate
// denies. Silent (allow, no injection) in `warn`/`off` mode, for subagent
// payloads, and on a `!direct` turn (the bypass already lifted the
// guardrails). Fails open like the other hooks.
import { loadConfig } from "./lib/config.mjs";
import { allow, cwdOf, emit, isSubagent, readStdinJson } from "./lib/hookio.mjs";
import { withSessionState } from "./lib/state.mjs";

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open
}
allow();

function main(payload) {
	if (isSubagent(payload)) return;
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	if (config.mode !== "enforce") return;

	let bypassed = false;
	withSessionState(String(payload.session_id ?? "unknown"), payload.turn_id ?? null, (state, turn) => {
		bypassed = turn.directBypass;
	});
	if (bypassed) return;

	emit({
		hook_specific_output: {
			additional_context:
				"Delegation mode is ENFORCE (.vibe/orchestrator.json): you are the orchestrator. " +
				"Do not call write_file or run shell commands yourself — the parent gate denies them for the main session; " +
				"edit is capped at " + config.maxEditedFilesPerTurn + " file(s) and " + config.maxEditLines + " changed lines per turn, on files you read this session. " +
				"Dispatch my-agent-vibe:coder for implementation and tests, my-agent-vibe:explore for read-only questions, " +
				"my-agent-vibe:reviewer (or my-agent-vibe:security-reviewer) for review. " +
				"Two agents.* steers to a stalled child in one turn unlock direct editing for that turn; " +
				"a `" + config.directPrefix + "` prompt prefix bypasses the parent guardrails for a single turn. " +
				"You own git: read-only inspection freely, commit only when the commit gate accepts it.",
		},
	});
}
