// Tests for vibe-plugin/ai.mistral.vibe/scripts/parent-gate.mjs — the
// delegation-parent-gate pre_tool hook plus its post_tool read_file tracker.
//
// The gate is the delegation's hard discipline on the MAIN session (spec R5):
// in enforce mode (the default) write_file is denied; edit is allowed only on
// files read this session (recorded by the post_tool tracker), at most
// maxEditedFilesPerTurn (default 2) files per turn and maxEditLines (20)
// changed lines; shell tools pass only the read-only allowlist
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

test("enforce: the first main-session write_file proceeds with the coder-routing warning (R1), the second is denied with the same reason", () => {
	const fx = fixture("deny-write", { config: ENFORCE });
	const first = hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "a.ts", content: "x" } });
	assert.equal(first.json.decision, undefined, "first offense is not denied");
	assert.match(first.json.system_message, /my-agent-vibe:coder/);
	assert.match(first.json.system_message, /!direct/, "the warning names the one-shot escape");
	const second = hook(fx, GATE, { tool_name: "write_file", tool_input: { file_path: "b.ts", content: "x" } });
	const reason = denied(second, /my-agent-vibe:coder/);
	assert.match(reason, /!direct/, "the deny reuses the same reason verbatim");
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
	const first = hook(fxDefault, GATE, writePayload());
	assert.equal(first.json.decision, undefined, "unconfigured = enforce with the soft first offense");
	assert.match(first.json.system_message, /Delegation is enforced/);
	denied(hook(fxDefault, GATE, writePayload("src/b.ts")), /Delegation is enforced/);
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

test("edit on files not read this session: first unread edit warns (R1), the second denies; allowed after a read_file post_tool", () => {
	const fx = fixture("edit-read", { config: ENFORCE });
	const first = hook(fx, GATE, editPayload("src/a.ts", "a", "b"));
	assert.equal(first.json.decision, undefined, "first unread edit proceeds with a warning");
	assert.match(first.json.system_message, /unread file/);
	denied(hook(fx, GATE, editPayload("src/other.ts", "a", "b")), /unread file/, "second unread edit in the turn denies");

	hook(fx, GATE, readPayload("src/a.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")));
});

test("R2 edit line cap and file cap (default 2 files / 20 lines per turn in total): R1 soft first offense per rule, then deny", () => {
	const fx = fixture("edit-caps", { config: ENFORCE });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	hook(fx, GATE, readPayload("src/c.ts"));
	hook(fx, GATE, readPayload("src/d.ts"));

	const big = Array.from({ length: 21 }, (_, i) => `line ${i}`).join("\n");
	const overLine = hook(fx, GATE, editPayload("src/a.ts", "old", big));
	assert.equal(overLine.json.decision, undefined, "first over-line edit warns");
	assert.match(overLine.json.system_message, /21 lines \(cap: 20\)/);
	denied(hook(fx, GATE, editPayload("src/b.ts", "old", big)), /21 lines \(cap: 20\)/, "second over-line edit denies");
	// F1 (ticket 08): the turn's line total is already over the cap and the
	// edit-lines warn-once is spent, so even a re-edit of the same file denies
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), /my-agent-vibe:coder/, "the per-turn total is spent: further edits deny");

	// A fresh turn resets both budgets: 2 files within the 20-line total are silent.
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b"), { turn_id: "turn-2" }), "turn-2: same file within the caps");
	allowed(hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-2" }), "R2: a 2nd file within the 20-line turn total is allowed silently");
	const overFile = hook(fx, GATE, editPayload("src/c.ts", "x", "y"), { turn_id: "turn-2" });
	assert.equal(overFile.json.decision, undefined, "the 3rd file is the file-cap first offense: warns");
	assert.match(overFile.json.system_message, /at most 2 file\(s\) per turn/);
	denied(hook(fx, GATE, editPayload("src/d.ts", "x", "y"), { turn_id: "turn-2" }), /at most 2 file/, "a further file in the turn denies");
});

test("the caps are configurable (maxEditedFilesPerTurn, maxEditLines)", () => {
	const fx = fixture("edit-custom", { config: { delegation: { mode: "enforce", maxEditedFilesPerTurn: 2, maxEditLines: 3 } } });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")));
	allowed(hook(fx, GATE, editPayload("src/b.ts", "a", "b")));
	const over = hook(fx, GATE, editPayload("src/a.ts", "a", "1\n2\n3\n4"));
	assert.equal(over.json.decision, undefined, "first over-cap edit warns (R1)");
	assert.match(over.json.system_message, /4 lines \(cap: 3\)/);
	denied(hook(fx, GATE, editPayload("src/b.ts", "a", "1\n2\n3\n4")), /4 lines \(cap: 3\)/, "second over-cap edit denies");
});

test("R2: configured maxEditedFilesPerTurn values other than 2 are honored (3 and 1)", () => {
	// cap 3: three files in one turn are allowed silently, the 4th warns (R1)
	const fx3 = fixture("cap-3", { config: { delegation: { mode: "enforce", maxEditedFilesPerTurn: 3 } } });
	for (const f of ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]) hook(fx3, GATE, readPayload(f));
	for (const f of ["src/a.ts", "src/b.ts", "src/c.ts"]) allowed(hook(fx3, GATE, editPayload(f, "x", "y")), f);
	const over3 = hook(fx3, GATE, editPayload("src/d.ts", "x", "y"));
	assert.equal(over3.json.decision, undefined, "4th file with cap 3: first offense warns");
	assert.match(over3.json.system_message, /at most 3 file\(s\) per turn/);

	// cap 1: the 2nd file warns (R1), the 3rd denies
	const fx1 = fixture("cap-1", { config: { delegation: { mode: "enforce", maxEditedFilesPerTurn: 1 } } });
	hook(fx1, GATE, readPayload("src/a.ts"));
	hook(fx1, GATE, readPayload("src/b.ts"));
	hook(fx1, GATE, readPayload("src/c.ts"));
	allowed(hook(fx1, GATE, editPayload("src/a.ts", "x", "y")));
	const over1 = hook(fx1, GATE, editPayload("src/b.ts", "x", "y"));
	assert.equal(over1.json.decision, undefined, "2nd file with cap 1: first offense warns");
	assert.match(over1.json.system_message, /at most 1 file\(s\) per turn/);
	denied(hook(fx1, GATE, editPayload("src/c.ts", "x", "y")), /at most 1 file/, "3rd file with cap 1 denies");
});

test("the file cap and its warn-once reset on a new turn", () => {
	const fx = fixture("edit-turn", { config: ENFORCE });
	for (const f of ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]) hook(fx, GATE, readPayload(f));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b"), { turn_id: "turn-1" }));
	allowed(hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-1" }), "2nd file within the default cap of 2");
	const capped = hook(fx, GATE, editPayload("src/c.ts", "x", "y"), { turn_id: "turn-1" });
	assert.equal(capped.json.decision, undefined, "file-cap first offense warns in turn-1");
	assert.match(capped.json.system_message, /at most 2 file/);
	denied(hook(fx, GATE, editPayload("src/d.ts", "x", "y"), { turn_id: "turn-1" }), /at most 2 file/, "second file-cap offense in turn-1 denies");
	allowed(hook(fx, GATE, editPayload("src/b.ts", "x", "y"), { turn_id: "turn-2" }), "the cap resets on the new turn");
	allowed(hook(fx, GATE, editPayload("src/c.ts", "x", "y"), { turn_id: "turn-2" }), "2nd file in turn-2 is within the cap again");
	const capped2 = hook(fx, GATE, editPayload("src/d.ts", "x", "y"), { turn_id: "turn-2" });
	assert.equal(capped2.json.decision, undefined, "the warn-once is fresh again in turn-2");
	assert.match(capped2.json.system_message, /at most 2 file/);
});

// --- F1 (ticket 08): maxEditLines is a per-turn TOTAL across the edited files ---

test("F1 (ticket 08): two 15-line edits on read files in one turn — the 2nd is the R1 line-cap warn + proceed, further overflow denies to coder; resets on a new turn; the single-edit cap still applies", () => {
	const fx = fixture("f1-cumulative", { config: ENFORCE });
	for (const f of ["src/a.ts", "src/b.ts", "src/c.ts"]) hook(fx, GATE, readPayload(f));
	const old15 = Array.from({ length: 15 }, (_, i) => `old ${i}`).join("\n");
	const new15 = Array.from({ length: 15 }, (_, i) => `new ${i}`).join("\n");

	allowed(hook(fx, GATE, editPayload("src/a.ts", old15, new15)), "the first 15-line edit is within the 20-line per-turn total");
	const second = hook(fx, GATE, editPayload("src/b.ts", old15, new15));
	assert.equal(second.json.decision, undefined, "R1: the cumulative overflow (30 > 20) warns and proceeds");
	assert.match(second.json.system_message, /30/);
	assert.match(second.json.system_message, /cap: 20/);
	assert.match(second.json.system_message, /total/);
	assert.match(second.json.system_message, /my-agent-vibe:coder/);
	denied(hook(fx, GATE, editPayload("src/c.ts", "x", "y")), /my-agent-vibe:coder/, "further overflow hard-denies (even 1 line on a 3rd file)");
	denied(hook(fx, GATE, editPayload("src/a.ts", "x", "y")), /my-agent-vibe:coder/, "re-editing a touched file also overflows the turn total");

	// A new turn resets the accumulator.
	allowed(hook(fx, GATE, editPayload("src/c.ts", old15, new15), { turn_id: "turn-2" }), "a fresh turn starts with a clean 20-line total");

	// The single-edit cap still bounds one edit.
	const big = Array.from({ length: 21 }, (_, i) => `l${i}`).join("\n");
	const over1 = hook(fx, GATE, editPayload("src/a.ts", "old", big), { turn_id: "turn-3" });
	assert.equal(over1.json.decision, undefined, "a 21-line single edit warns (R1)");
	assert.match(over1.json.system_message, /21 lines \(cap: 20\)/);
	denied(hook(fx, GATE, editPayload("src/b.ts", "old", big), { turn_id: "turn-3" }), /21 lines \(cap: 20\)/, "the second over-line edit denies");
});

test("F1 (ticket 08): softFirstOffense: false hard-denies the first cumulative overflow", () => {
	const fx = fixture("f1-hard", { config: { delegation: { mode: "enforce", softFirstOffense: false } } });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	const old15 = Array.from({ length: 15 }, (_, i) => `old ${i}`).join("\n");
	const new15 = Array.from({ length: 15 }, (_, i) => `new ${i}`).join("\n");
	allowed(hook(fx, GATE, editPayload("src/a.ts", old15, new15)));
	denied(hook(fx, GATE, editPayload("src/b.ts", old15, new15)), /30/, "soft off: the cumulative overflow denies immediately");
	denied(hook(fx, GATE, editPayload("src/b.ts", old15, new15)), /my-agent-vibe:coder/);
});

test("two steer tools (message/interrupt/resume) unlock editing; agents_spawn does not count", () => {
	// softFirstOffense pinned off: this test isolates the steer-unlock mechanics
	// (the R1 interplay has its own test below).
	const fx = fixture("steer-unlock", { config: { delegation: { mode: "enforce", softFirstOffense: false } } });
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
	const gatedAgain = hook(fx, GATE, writePayload(), { turn_id: "turn-2" });
	assert.equal(gatedAgain.json.decision, undefined, "the next turn is gated again: first offense warns (R1)");
	assert.match(gatedAgain.json.system_message, /Delegation is enforced/);
	denied(hook(fx, GATE, writePayload("src/other.ts"), { turn_id: "turn-2" }), /Delegation is enforced/, "the second write in the next turn denies");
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
	const first = hook(fx, GATE, writePayload());
	assert.equal(first.json.decision, undefined, "first offense: steering warning only");
	assert.doesNotMatch(first.json.system_message, /fail-open/, "the R1 warning is not a degradation notice");
	const out = hook(fx, GATE, writePayload("src/b.ts"));
	denied(out, /Delegation is enforced/);
	assert.equal(out.json.system_message, undefined, "no notice on a healthy deny");
	hook(fx, GATE, readPayload("src/a.ts"));
	allowed(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), "healthy allow is silent");
});

// --- R1: soft first offense per rule per turn (ticket drr/02) ----------------
// In enforce mode with the default softFirstOffense=true, the FIRST violation
// of a given rule in a turn proceeds with a system_message steering warning
// (the verbatim deny reason); the SECOND violation of the same rule in the same
// turn is denied. warn mode and softFirstOffense:false are unchanged.

test("R1: first write_file in a turn proceeds with a system_message steering warning; the second is denied with the same reason", () => {
	const fx = fixture("r1-write", { config: ENFORCE });
	const first = hook(fx, GATE, writePayload("src/a.ts"));
	assert.equal(first.json.decision, undefined, "first offense is not denied");
	assert.match(first.json.system_message, /Delegation is enforced/);
	assert.match(first.json.system_message, /my-agent-vibe:coder/, "the warning names the role to delegate to");
	const second = hook(fx, GATE, writePayload("src/b.ts"));
	const reason = denied(second, /Delegation is enforced/);
	assert.match(reason, /my-agent-vibe:coder/, "the deny reuses the same role-routing reason verbatim");
	assert.equal(second.json.system_message, undefined, "the hard deny carries no extra note");
});

test("R1: per-rule independence — one warned write AND one warned unread edit AND one warned over-file-cap edit AND one warned over-line edit in the same turn", () => {
	const fx = fixture("r1-rules", { config: ENFORCE });
	hook(fx, GATE, readPayload("src/a.ts"));
	hook(fx, GATE, readPayload("src/b.ts"));
	hook(fx, GATE, readPayload("src/c.ts"));

	const big = Array.from({ length: 21 }, (_, i) => `l${i}`).join("\n");

	const w = hook(fx, GATE, writePayload("src/w.ts"));
	assert.equal(w.json.decision, undefined);
	assert.match(w.json.system_message, /my-agent-vibe:coder/);

	const u = hook(fx, GATE, editPayload("src/unread.ts", "a", "b"));
	assert.equal(u.json.decision, undefined);
	assert.match(u.json.system_message, /unread file/);

	// a.ts is the 3rd distinct file (w.ts and unread.ts reserved their paths): file-cap first offense warns
	// (taken while the per-turn line total is still low — F1 makes maxEditLines a per-turn TOTAL)
	const f = hook(fx, GATE, editPayload("src/a.ts", "x", "y"));
	assert.equal(f.json.decision, undefined, "file-cap first offense warns too");
	assert.match(f.json.system_message, /at most 2 file/);

	const l = hook(fx, GATE, editPayload("src/b.ts", "old", big));
	assert.equal(l.json.decision, undefined);
	assert.match(l.json.system_message, /21 lines \(cap: 20\)/);

	// every rule has now warned once this turn: the same rules deny
	denied(hook(fx, GATE, writePayload("src/w2.ts")), /Delegation is enforced/);
	denied(hook(fx, GATE, editPayload("src/unread2.ts", "a", "b")), /unread file/);
	denied(hook(fx, GATE, editPayload("src/c.ts", "old", big)), /21 lines \(cap: 20\)/);
	denied(hook(fx, GATE, editPayload("src/c.ts", "x", "y")), /my-agent-vibe:coder/, "the per-turn line total is spent: further edits deny");
});

test("R1: the warn-once state resets on a new turn", () => {
	const fx = fixture("r1-turn", { config: ENFORCE });
	const w1 = hook(fx, GATE, writePayload("src/a.ts"), { turn_id: "turn-1" });
	assert.equal(w1.json.decision, undefined);
	assert.ok(w1.json.system_message);
	denied(hook(fx, GATE, writePayload("src/b.ts"), { turn_id: "turn-1" }), /Delegation is enforced/);
	const w2 = hook(fx, GATE, writePayload("src/c.ts"), { turn_id: "turn-2" });
	assert.equal(w2.json.decision, undefined, "the new turn warns again");
	assert.ok(w2.json.system_message);
	denied(hook(fx, GATE, writePayload("src/d.ts"), { turn_id: "turn-2" }), /Delegation is enforced/);
});

test("R1: softFirstOffense: false restores the hard deny on the first offense", () => {
	const fx = fixture("r1-hard", { config: { delegation: { mode: "enforce", softFirstOffense: false } } });
	denied(hook(fx, GATE, writePayload()), /Delegation is enforced/);
	denied(hook(fx, GATE, editPayload("src/a.ts", "a", "b")), /unread file/);
});

test("R1: warn mode still warns on every offense and never denies, whatever softFirstOffense says", () => {
	const fx = fixture("r1-warn", { config: { delegation: { mode: "warn", softFirstOffense: true } } });
	for (let i = 0; i < 3; i += 1) {
		const out = hook(fx, GATE, writePayload(`src/w${i}.ts`));
		assert.equal(out.json.decision, undefined, "warn mode never denies");
		assert.match(out.json.system_message, /my-agent-vibe:coder/, "every offense notifies (no warn-once in warn mode)");
	}
});

test("R1: steer-unlock interplay — 2 steers unlock editing on top of warn-once, and the unlock needs no warn-once", () => {
	const fx = fixture("r1-steer", { config: ENFORCE });
	hook(fx, GATE, { tool_name: "agents_spawn", tool_input: { config_name: "my-agent-vibe:coder" } });
	hook(fx, GATE, { tool_name: "agents.send_message", tool_input: { session_id: "child-1", message: "go" } });
	// one steer: still gated; the first write warns (does not unlock)
	const w = hook(fx, GATE, writePayload("src/a.ts"));
	assert.equal(w.json.decision, undefined);
	assert.ok(w.json.system_message, "one steer is below the threshold: still soft-gated");
	denied(hook(fx, GATE, writePayload("src/b.ts")), /Delegation is enforced/, "second write denies");
	// second steer unlocks editing (the unlock lifts the edit caps only, exactly
	// as before — write_file itself stays denied)
	hook(fx, GATE, { tool_name: "agents.interrupt", tool_input: { session_id: "child-1" } });
	allowed(hook(fx, GATE, editPayload("src/unread.ts", "a", "b")), "unlocked: caps lifted, unread edit allowed silently");
	denied(hook(fx, GATE, writePayload("src/c.ts")), /Delegation is enforced/, "write_file stays denied after unlock, as before");
});
