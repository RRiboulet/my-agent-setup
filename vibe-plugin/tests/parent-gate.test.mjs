// Tests for vibe-plugin/ai.mistral.vibe/scripts/parent-gate.mjs — the
// delegation-parent-gate pre_tool hook plus its post_tool read_file tracker.
//
// The gate is the delegation's hard discipline on the MAIN session (spec R5):
// in enforce mode (the default) write_file is denied; edit is allowed only on
// files read this session (recorded by the post_tool tracker), at most 1 file
// per turn and 20 changed lines; shell tools pass only the read-only allowlist
// plus `git add … && git commit …` bookkeeping; process_start is denied. Two
// agents.* steers unlock editing for the turn; a !direct marker (written by
// delegation-direct) bypasses the guardrails for the turn. Subagent payloads
// are never gated; warn emits a system_message only; off passes. Contract:
// JSON payload on stdin, silence (allow) or a decision JSON on stdout, always
// exit 0 — every test spawns the script the way the hook runner does.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ENFORCE, OFF, WARN, allowed, denied, fixture, hook, runHook, script } from "./helpers.mjs";

const GATE = "parent-gate.mjs";

const writePayload = (filePath = "src/a.ts", content = "x") => ({
	tool_name: "file_system.write_file",
	tool_input: { file_path: filePath, content },
});
const editPayload = (filePath, oldString, newString) => ({
	tool_name: "file_system.edit",
	tool_input: { file_path: filePath, old_string: oldString, new_string: newString },
});
const bashPayload = (command) => ({ tool_name: "file_system.bash", tool_input: { command } });
const readPayload = (filePath) => ({
	hook_event_name: "post_tool",
	tool_name: "file_system.read_file",
	tool_input: { path: filePath },
	tool_status: "success",
	tool_output: { path: filePath, content: "…" },
});

// --- write_file ---------------------------------------------------------------

test("enforce denies the main session write_file, routing to the coder child", () => {
	const fx = fixture("deny-write", { config: ENFORCE });
	for (const tool of ["file_system.write_file", "write_file"]) {
		const reason = denied(hook(fx, GATE, { tool_name: tool, tool_input: { file_path: "a.ts", content: "x" } }), /my-agent-vibe:coder/);
		assert.match(reason, /!direct/, "the reason names the one-shot escape");
	}
});

test("a subagent payload is never gated, even for write_file in enforce mode", () => {
	const fx = fixture("child-write", { config: ENFORCE });
	allowed(hook(fx, GATE, { ...writePayload(), parent_session_id: "child-123" }));
	allowed(hook(fx, GATE, { ...bashPayload("rm -rf ."), parent_session_id: "child-123" }));
});

test("off mode passes everything; unconfigured defaults to enforce", () => {
	const fxOff = fixture("off", { config: OFF });
	allowed(hook(fxOff, GATE, writePayload()));
	allowed(hook(fxOff, GATE, bashPayload("rm -rf .")));

	const fxDefault = fixture("default", { config: {} });
	denied(hook(fxDefault, GATE, writePayload()), /Delegation is enforced/);
});

test("warn mode lets the tool run but emits a system_message", () => {
	const fx = fixture("warn", { config: WARN });
	const out = hook(fx, GATE, writePayload());
	assert.equal(out.json.decision, undefined, "no deny decision in warn mode");
	assert.match(out.json.system_message, /my-agent-vibe:coder/);
	const shell = hook(fx, GATE, bashPayload("npm test"));
	assert.match(shell.json.system_message, /read-only/);
});

test("a payload without stdin JSON fails open", () => {
	const fx = fixture("badjson", { config: ENFORCE });
	const result = runHook(script(GATE), "not json", { PLUGIN_DATA: fx.data, HOME: fx.home, __cwd: fx.cwd });
	assert.equal(result.status, 0);
	assert.equal(result.stdout, "");
});

// --- edit caps -----------------------------------------------------------------

test("edit is denied on files not read this session, allowed after a read_file post_tool", () => {
	const fx = fixture("edit-read", { config: ENFORCE });
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), /unread file/);

	hook(fx, GATE, readPayload("src/a.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")));
});

test("edit is denied beyond maxEditLines changed lines and beyond one file per turn", () => {
	const fx = fixture("edit-caps", { config: ENFORCE });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));

	const big = Array.from({ length: 21 }, (_, i) => `line ${i}`).join("\n");
	denied(hook(fx, GATE, editPayload("src/a.ts", "old", big)), /21 lines \(cap: 20\)/);

	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b"))); // 1 changed line, 1st file
	denied(hook(fx, GATE, editPayload("src/b.ts", "x", "y")), /at most 1 file\(s\) per turn/);
	allowed(hook(fx, GATE, editPayload("src/a.ts", "b", "c")), "same file again is still within the cap");
});

test("the caps are configurable (maxEditedFilesPerTurn, maxEditLines)", () => {
	const fx = fixture("edit-custom", { config: { delegation: { mode: "enforce", maxEditedFilesPerTurn: 2, maxEditLines: 3 } } });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")));
	allowed(hook(fx, GATE, editPayload("src/b.ts", "a", "b")));
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "1\n2\n3\n4")), /4 lines \(cap: 3\)/);
});

test("the file cap resets on a new turn", () => {
	const fx = fixture("edit-turn", { config: ENFORCE });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b"), { turn_id: "turn-1" }));
	denied(hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-1" }), /at most 1 file/);
	allowed(hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-2" }));
});

test("two steer tools (message/interrupt/resume) unlock editing; agents_spawn does not count", () => {
	const fx = fixture("steer-unlock", { config: ENFORCE });
	hook(fx, GATE, { tool_name: "agents_spawn", tool_input: { config_name: "my-agent-vibe:coder" } });
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), /unread file/, "spawning a child is not a steer: still below the threshold");
	hook(fx, GATE, { tool_name: "agents.send_message", tool_input: { session_id: "child-1", message: "go" } });
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), /unread file/, "one steer is below the threshold");
	hook(fx, GATE, { tool_name: "agents.interrupt", tool_input: { session_id: "child-1" } });
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), "two steers unlock editing for the turn");
	const big = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
	allowed(hook(fx, GATE, editPayload("src/unread.ts", "old", big)), "unlocked: caps lifted");
});

test("a !direct marker bypasses the guardrails for that turn only", () => {
	const fx = fixture("direct-bypass", { config: ENFORCE });
	// simulate delegation-direct having written the marker for turn-1
	hook(fx, "delegation-direct.mjs", {
		hook_event_name: "pre_agent",
		agent_name: "default",
		prompt: "!direct fix the typo",
		turn_id: "turn-1",
	});
	allowed(hook(fx, GATE, writePayload(), { turn_id: "turn-1" }), "bypassed turn allows write_file");
	denied(hook(fx, GATE, writePayload(), { turn_id: "turn-2" }), /Delegation is enforced/, "the next turn is gated again");
});

// --- shell allowlist ------------------------------------------------------------

test("simple read-only shell commands pass in enforce mode", () => {
	const fx = fixture("readonly", { config: ENFORCE });
	for (const command of [
		"ls",
		"git status",
		"git diff -- src",
		"git log --oneline",
		"git rev-parse --verify HEAD",
		"cat README.md",
		"grep -n foo src/",
		"ls | head",
		"git show HEAD~1 | wc",
		"gh pr list",
	]) {
		allowed(hook(fx, GATE, bashPayload(command)), command);
	}
});

test("git bookkeeping passes the parent gate (the commit gate still authorizes it)", () => {
	const fx = fixture("bookkeeping", { config: ENFORCE });
	allowed(hook(fx, GATE, bashPayload("git add src/a.ts && git commit -m x")));
});

test("mutating, chaining, redirecting and background shell calls are denied", () => {
	const fx = fixture("deny-shell", { config: ENFORCE });
	for (const [tool, input] of [
		["file_system.bash", { command: "rm -rf ." }],
		["file_system.bash", { command: "ls && rm x" }],
		["file_system.bash", { command: "cat x > y" }],
		["file_system.bash", { command: "git push" }],
		["file_system.bash", { command: "npm test" }],
		["file_system.bash", { command: "find . -delete" }],
		["file_system.bash", { command: "ls | grep x" }],
		["bash", { command: "make build" }],
		["process_start", { command: "npm run watch" }],
		["file_system.process_start", { command: "tail -f log" }],
	]) {
		denied(hook(fx, GATE, { tool_name: tool, tool_input: input }), /my-agent-vibe:(explore|coder)/);
	}
});

test("a shell payload without a command fails open; out-of-scope tools are untouched", () => {
	const fx = fixture("scope", { config: ENFORCE });
	allowed(hook(fx, GATE, { tool_name: "file_system.bash", tool_input: {} }));
	for (const tool of ["file_system.read_file", "agents_spawn", "vibe.todo", "connector_web_search_search"]) {
		allowed(hook(fx, GATE, { tool_name: tool, tool_input: {} }), tool);
	}
});

// --- R5: fail-open visibility ---------------------------------------------------

test("a hook internal error fails open AND emits exactly one session-level degradation notice naming the guardrail", () => {
	const fx = fixture("failopen", { config: ENFORCE });
	// Corrupt the session state so the gate's decision callback throws inside
	// the state layer (readFiles is not an array): the hook fails open.
	mkdirSync(join(fx.data, "state"), { recursive: true });
	writeFileSync(join(fx.data, "state", "sess-main.json"), JSON.stringify({ turnId: "turn-1", turn: {}, readFiles: 5 }));

	// An edit on an unread file is normally DENIED; with the broken state the
	// gate fails open — no deny decision, the action proceeds — and the first
	// error surfaces one notice naming the degraded guardrail.
	const first = hook(fx, GATE, editPayload("src/a.ts", "a", "b"));
	assert.equal(first.json.decision, undefined, "fail-open: no deny decision, the edit proceeds");
	assert.match(first.json.system_message, /fail-open/);
	assert.match(first.json.system_message, /parent gate/, "the notice names the degraded guardrail");

	// The degradation is recorded in the PLUGIN_DATA session state…
	const state = JSON.parse(readFileSync(join(fx.data, "state", "sess-main.json"), "utf8"));
	assert.ok(state.degradations["parent-gate"], "recorded in the session state");

	// …so a second error — even on a later turn, the record is session-level —
	// still fails open but emits no second notice.
	const second = hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-2" });
	allowed(second); // exactly one notice: the second error is silent
	assert.equal(second.json, null);
});

test("a healthy hook run produces no degradation notice", () => {
	const fx = fixture("healthy", { config: ENFORCE });
	const out = hook(fx, GATE, writePayload());
	denied(out, /Delegation is enforced/);
	assert.equal(out.json.system_message, undefined, "no notice on a healthy deny");
	hook(fx, GATE, readPayload("src/a.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), "healthy allow is silent");
});
