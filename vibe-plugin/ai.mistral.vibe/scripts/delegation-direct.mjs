#!/usr/bin/env node
// delegation-direct: pre_agent on the main session (R6). A case-insensitive
// `!direct` (delegation.directPrefix) prefix on the user prompt is stripped via
// a `prompt` rewrite and recorded as a one-shot marker in PLUGIN_DATA
// (session+turn) that delegation-parent-gate consumes: the parent guardrails
// are bypassed for that turn only — never the reserve locks or the commit
// gate, which are separate hooks. A prompt without the prefix is untouched.
// Fails open on any error.
import { loadConfig } from "./lib/config.mjs";
import { allow, cwdOf, emit, isSubagent, readStdinJson } from "./lib/hookio.mjs";
import { withSessionState } from "./lib/state.mjs";

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
	if (payload.hook_event_name !== "pre_agent") return;
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	const prompt = String(payload.prompt ?? "");
	const trimmed = prompt.trimStart();
	const directRegex = new RegExp(`^${escapeRegExp(config.directPrefix)}(?=\\s|$)`, "i");
	const match = directRegex.exec(trimmed);
	// Always touch the state so the turn marker advances even on plain prompts;
	// the one-shot flag is set only when the prefix matched.
	withSessionState(String(payload.session_id ?? "unknown"), payload.turn_id ?? null, (state, turn) => {
		if (match) turn.directBypass = true; // one-shot: the turn block resets on the next turn
	});
	if (!match) return; // no prefix: leave the prompt alone

	const rest = trimmed.slice(match[0].length).trim();
	emit({ hook_specific_output: { prompt: rest } });
}
