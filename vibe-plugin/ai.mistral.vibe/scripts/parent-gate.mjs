#!/usr/bin/env node
// delegation-parent-gate: the pre_tool half of the Vibe parent guardrails (R5),
// plus the post_tool read_file tracker that feeds the "edit only files read
// this session" rule. The main session is the orchestrator: in `enforce` mode
// (the default when unconfigured) `write_file` is denied outright and `edit`
// is allowed only on files read this session, at most maxEditedFilesPerTurn
// files per turn and maxEditLines changed lines IN TOTAL across those files
// per turn (spec R2 as shipped by ticket 08: a per-turn cumulative budget,
// not a per-edit one); shell tools are limited to
// the read-only allowlist (lib/shell.mjs, kept from the tested gate) plus
// `git add … && git commit …` bookkeeping, and process_start is denied. With
// `softFirstOffense` (default on, spec R1) the FIRST violation of a given rule
// in a turn proceeds with a system_message steering warning naming the role;
// only the SECOND same-rule violation in the turn is denied. Two
// `agents.*` steers in a turn unlock editing for that turn; a `!direct` marker
// (written by delegation-direct) bypasses the guardrails for that turn only.
// Subagents (parent_session_id set) are never gated. `warn` emits a
// system_message only; `off` passes. Cross-call state lives in PLUGIN_DATA
// keyed by session/turn. Any error fails open (the gated action proceeds) and
// is recorded as a once-per-session degradation notice naming this guardrail
// (spec R5).
import { loadConfig } from "./lib/config.mjs";
import { extractEditInfo, normalizeFilePath } from "./lib/editinfo.mjs";
import { PROCESS_START, SHELL_TOOLS, isAllowedShellCommand } from "./lib/shell.mjs";
import { allow, cwdOf, deny, isAgentsTool, isSteerTool, isSubagent, note, readStdinJson, shortTool } from "./lib/hookio.mjs";
import { guardedSessionState, recordDegradation } from "./lib/state.mjs";

const WRITE_TOOL = "write_file";
const EDIT_TOOL = "edit";
/** Guardrail id for the R5 fail-open degradation notice. */
const GUARDRAIL = "parent-gate";

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open: a hook error must never trap the session — but record and
	// surface the degradation once per session (spec R5)
	const notice = recordDegradation(String(payload.session_id ?? "unknown"), payload.turn_id ?? null, GUARDRAIL);
	if (notice) note(notice);
}
allow();

function main(payload) {
	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	const sessionId = String(payload.session_id ?? "unknown");
	const turnId = payload.turn_id ?? null;
	const tool = String(payload.tool_name ?? "");
	const short = shortTool(tool);

	// post_tool (delegation-read-tracker): record files read this session so the
	// edit rule can tell "already read" from "unread". Only fires when the tool
	// body actually ran.
	if (payload.hook_event_name === "post_tool") {
		if (short === "read_file" && payload.tool_status === "success") {
			const input = payload.tool_input ?? {};
			const raw =
				typeof input.path === "string" ? input.path : typeof input.file_path === "string" ? input.file_path : "";
			const abs = normalizeFilePath(raw, cwd);
			if (abs) {
				const { notice } = guardedSessionState(sessionId, turnId, GUARDRAIL, (state) => {
					if (!state.readFiles.includes(abs)) state.readFiles.push(abs);
				});
				if (notice) note(notice);
			}
		}
		return;
	}

	// pre_tool: only the main session is gated; children keep their full toolset.
	if (isSubagent(payload)) return;
	if (config.mode === "off") return;

	// R1 soft first offense: in enforce mode with softFirstOffense on, the
	// first violation of a given rule in a turn proceeds with a system_message
	// steering warning (the verbatim deny reason); the second hard-denies.
	const softFirst = config.mode === "enforce" && config.softFirstOffense === true;
	const softWarnOnce = (turn, rule, reason) => {
		if (!softFirst || turn.warnedRules.includes(rule)) return null;
		turn.warnedRules.push(rule);
		return { action: "warn", reason };
	};

	// Steers (message/interrupt/resume to an existing child) count toward the
	// unlock threshold; spawning a child does not. The agents.* call itself is
	// always allowed.
	if (isAgentsTool(tool)) {
		if (config.mode === "enforce" && isSteerTool(tool)) {
			const { notice } = guardedSessionState(sessionId, turnId, GUARDRAIL, (state, turn) => {
				turn.steerCount += 1;
				if (turn.steerCount >= config.steerUnlockThreshold) turn.editUnlocked = true;
			});
			if (notice) note(notice);
		}
		return;
	}

	// One lock acquisition computes the whole decision and mutates the turn
	// state, so parallel tool calls in one turn are serialized correctly.
	const { result: decision, notice } = guardedSessionState(sessionId, turnId, GUARDRAIL, (state, turn) => {
		// A !direct marker (set by delegation-direct for this turn) bypasses the
		// parent guardrails only — never the reserve locks or the commit gate,
		// which are separate hooks.
		if (turn.directBypass) return { action: "allow" };

		const input = payload.tool_input ?? {};

		if (short === EDIT_TOOL) {
			const info = extractEditInfo(short, input, cwd);
			if (turn.editUnlocked) {
				if (info.path && !turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
				turn.editedLines += info.changedLines;
				return { action: "allow" };
			}
			if (!info.path) return { action: "refuse", reason: "Parent edit requires a target file path." };
			if (!state.readFiles.includes(info.path)) {
				const reason = `Parent cannot edit unread file "${info.path}". Read it first with read_file, or delegate to my-agent-vibe:coder.`;
				const soft = softWarnOnce(turn, "edit-unread", reason);
				if (soft) {
					if (!turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
					turn.editedLines += info.changedLines;
					return soft;
				}
				return { action: "refuse", reason };
			}
			if (info.changedLines > config.maxEditLines) {
				const reason =
					`Parent edit to "${info.path}" changes ${info.changedLines} lines (cap: ${config.maxEditLines}). ` +
					"Delegate larger edits to my-agent-vibe:coder.";
				const soft = softWarnOnce(turn, "edit-lines", reason);
				if (soft) {
					if (!turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
					turn.editedLines += info.changedLines;
					return soft;
				}
				return { action: "refuse", reason };
			}
			// Spec R2 (ticket 08): maxEditLines also bounds the per-turn TOTAL across
			// the edited files, checked together with the distinct-file count below
			// and layered under the same R1 warn-once rule ("edit-lines"): the first
			// line-cap offense of the turn warns + steers, the second hard-denies.
			const turnTotalLines = turn.editedLines + info.changedLines;
			if (turnTotalLines > config.maxEditLines) {
				const reason =
					`Parent edit to "${info.path}" adds ${info.changedLines} changed line(s); this turn's total would be ${turnTotalLines} ` +
					`(cap: ${config.maxEditLines} total across up to ${config.maxEditedFilesPerTurn} files per turn). ` +
					"Delegate larger edits to my-agent-vibe:coder.";
				const soft = softWarnOnce(turn, "edit-lines", reason);
				if (soft) {
					if (!turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
					turn.editedLines = turnTotalLines;
					return soft;
				}
				return { action: "refuse", reason };
			}
			if (!turn.editedFiles.includes(info.path) && turn.editedFiles.length >= config.maxEditedFilesPerTurn) {
				const reason =
					`Parent can edit at most ${config.maxEditedFilesPerTurn} file(s) per turn (already touched: ${turn.editedFiles.join(", ")}). ` +
					"Delegate multi-file edits to my-agent-vibe:coder.";
				const soft = softWarnOnce(turn, "edit-files", reason);
				if (soft) {
					if (!turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
					turn.editedLines += info.changedLines;
					return soft;
				}
				return { action: "refuse", reason };
			}
			// Reserve the path immediately on allow so parallel tool calls in the
			// same turn are caught. Guarded: re-editing the same file must not
			// double-count against the maxEditedFilesPerTurn budget (pi uses a Set).
			if (!turn.editedFiles.includes(info.path)) turn.editedFiles.push(info.path);
			turn.editedLines += info.changedLines;
			return { action: "allow" };
		}

		if (short === WRITE_TOOL) {
			const reason =
				"Delegation is enforced, so the main session does not create or rewrite files directly. " +
				"Dispatch a my-agent-vibe:coder child with a self-contained brief (task, constraints, acceptance criteria, verification commands); it owns the edits. " +
				`A one-shot \`${config.directPrefix}\` prompt prefix bypasses this gate for a single turn.`;
			const soft = softWarnOnce(turn, "write", reason);
			if (soft) {
				const abs = normalizeFilePath(
					typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : "",
					cwd,
				);
				if (abs && !turn.editedFiles.includes(abs)) turn.editedFiles.push(abs);
				const info = extractEditInfo(short, input, cwd);
				turn.editedLines += info.changedLines;
				return soft;
			}
			return { action: "refuse", reason };
		}

		if (short === PROCESS_START) {
			return {
				action: "refuse",
				reason:
					"Delegation is enforced, so the main session does not start background processes. " +
					"Delegate builds, tests and long-running commands to a my-agent-vibe:coder child.",
			};
		}

		if (SHELL_TOOLS.has(short)) {
			const command = input.command;
			if (typeof command !== "string" || command.trim() === "") return { action: "allow" }; // nothing to judge: fail open
			if (isAllowedShellCommand(command)) return { action: "allow" };
			const first = command.trim().split(/\s+/, 1)[0] ?? command;
			return {
				action: "refuse",
				reason:
					`Delegation is enforced, so the main session runs only simple read-only inspection and git bookkeeping, not \`${first}\`. ` +
					"Delegate to my-agent-vibe:explore for read-only questions and my-agent-vibe:coder for builds, tests and edits; " +
					"you own git commits once the commit gate accepts them.",
			};
		}

		return { action: "allow" };
	});

	if (notice) note(notice); // R5: once per session; the gated action still proceeds

	if (decision && decision.action === "refuse") {
		if (config.mode === "warn") note(decision.reason);
		else deny(decision.reason);
	} else if (decision && decision.action === "warn") {
		// R1 soft first offense: the action proceeds, with the deny reason
		// surfaced verbatim as a system_message steering warning.
		note(decision.reason);
	}
}
