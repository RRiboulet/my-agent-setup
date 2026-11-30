#!/usr/bin/env node
// delegation-commit-gate: pre_tool on shell commit/push/gh-pr commands + the
// post_tool edit tracker (R9). When verification.command is configured, a
// `git commit` / `git push` / `gh pr create` / `gh pr merge` is denied unless
// a verify marker in PLUGIN_DATA (written by delegation-settle-verify on a
// successful run) is newer than the last recorded edit (post_tool on
// write_file/edit). With no command configured, or no edits recorded yet, the
// gate passes. Applies to every session. Fails open on any error, which is
// recorded as a once-per-session degradation notice naming this guardrail
// (spec R5).
import { loadConfig } from "./lib/config.mjs";
import { isCommitLikeCommand, SHELL_TOOLS } from "./lib/shell.mjs";
import { allow, cwdOf, deny, note, readStdinJson, rootIdOf, shortTool } from "./lib/hookio.mjs";
import { guardedSessionState, recordDegradation } from "./lib/state.mjs";

/** Guardrail id for the R5 fail-open degradation notice. */
const GUARDRAIL = "commit-gate";

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open — but record and surface the degradation once per session (R5)
	const notice = recordDegradation(rootIdOf(payload), payload.turn_id ?? null, GUARDRAIL);
	if (notice) note(notice);
}
allow();

function main(payload) {
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	// State is keyed by the ROOT session, so edits made by subagents (coder
	// children) arm the gate for the main session's commits too — pi tracks
	// parent and child edits alike.
	const rootId = rootIdOf(payload);
	const turnId = payload.turn_id ?? null;
	const short = shortTool(payload.tool_name);

	// post_tool (delegation-edit-tracker): remember when the last successful
	// write/edit happened, so the commit gate can demand a fresher verify marker.
	if (payload.hook_event_name === "post_tool") {
		if ((short === "write_file" || short === "edit") && payload.tool_status === "success") {
			const { notice } = guardedSessionState(rootId, turnId, GUARDRAIL, (state) => {
				state.lastEditAt = Date.now();
			});
			if (notice) note(notice);
		}
		return;
	}

	if (payload.hook_event_name !== "pre_tool") return;
	if (!SHELL_TOOLS.has(short)) return;
	const command = payload.tool_input?.command;
	if (typeof command !== "string" || !command.trim()) return; // nothing to judge: fail open
	if (!isCommitLikeCommand(command)) return;
	if (!config.verification) return; // no verification configured: nothing to demand

	const { state, notice } = guardedSessionState(rootId, turnId, GUARDRAIL, () => {});
	if (notice) note(notice); // R5: once per session; the command still runs
	const lastEditAt = state?.lastEditAt ?? 0;
	const verifyMarkerAt = state?.verifyMarkerAt ?? 0;
	if (lastEditAt <= 0) return; // no recorded edit: nothing to verify yet
	if (verifyMarkerAt >= lastEditAt) return; // a marker newer than the last edit exists

	deny(
		`Commit gate: \`${command.trim().split(/\s+/, 2).join(" ")}\` is denied — the last edit was at ${new Date(lastEditAt).toISOString()} ` +
			`but the newest verify marker is ${verifyMarkerAt > 0 ? new Date(verifyMarkerAt).toISOString() : "missing"}. ` +
			`Run \`${config.verification.command}\` (or let the settle hook run it) and commit again.`,
	);
}
