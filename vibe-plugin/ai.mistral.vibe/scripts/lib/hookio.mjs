// Shared wire-protocol helpers for the my-agent-vibe hook scripts.
//
// Every hook is a stateless shell script: Vibe spawns it in the session cwd
// with the event payload as JSON on stdin and reads the decision from stdout.
// The protocol (see the Vibe hooks docs): exit 0 + empty stdout = allow,
// exit 0 + a structured-response JSON object = act on its fields, anything
// else = failure, which fails OPEN (the gated action proceeds) unless the
// hook is declared `strict`. These hooks are all non-strict on purpose: a
// broken hook must never trap a session. So every script wraps its body in
// try/catch and exits 0 no matter what.

import { readFileSync } from "node:fs";

/** Read the JSON payload from stdin; null when absent or malformed (fail open). */
export function readStdinJson() {
	try {
		return JSON.parse(readFileSync(0, "utf8"));
	} catch {
		return null;
	}
}

/** The session folder the hook was spawned in (payload wins, cwd is the fallback). */
export function cwdOf(payload) {
	return typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
}

/**
 * The short tool name: `file_system.write_file` → `write_file`,
 * `process.process_start` → `process_start`, a bare `bash` stays `bash`.
 */
export function shortTool(tool) {
	const text = String(tool ?? "");
	const dot = text.lastIndexOf(".");
	return dot >= 0 ? text.slice(dot + 1) : text;
}

/** True for tools in the `agents` namespace (`agents_spawn`, `agents.send`, …). */
export function isAgentsTool(tool) {
	return /^agents[_.]/.test(String(tool ?? ""));
}

/**
 * True for steer tools only — messaging/interrupting/resuming an existing
 * child (`agents.send_message`, `agents_interrupt`, …). Spawning a new child
 * (`agents_spawn`) is not a steer and never counts toward the unlock, matching
 * pi, where only `subagent_interrupt`/`subagent_resume`/`subagent_answer` count.
 */
export function isSteerTool(tool) {
	return /^agents[_.](send_message|interrupt|resume|answer)$/i.test(String(tool ?? ""));
}

/** True when the payload comes from a subagent (children are never gated). */
export function isSubagent(payload) {
	return Boolean(payload?.parent_session_id);
}

/** The session's root id: subagents share their parent's root (locks, …). */
export function rootIdOf(payload) {
	return String(payload?.parent_session_id ?? payload?.session_id ?? "unknown");
}

export function emit(obj) {
	process.stdout.write(JSON.stringify(obj));
}

/** Allow / fail open: exit 0 with no output. */
export function allow() {
	process.exit(0);
}

/** Deny a pre_tool call / reject a post_agent response. */
export function deny(reason) {
	emit({ decision: "deny", reason: String(reason) });
	process.exit(0);
}

/** Allow but surface a UI note (`warn` mode: the tool still runs). */
export function note(systemMessage) {
	emit({ system_message: String(systemMessage) });
	process.exit(0);
}
