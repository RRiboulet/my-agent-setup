// Live smoke for the whole delegation core: one fixture project (a real git
// repo with .vibe/orchestrator.json) and scripted hook payloads piped into the
// hook scripts exactly as Vibe's runner would, asserting the deny/allow JSON
// per scenario end to end (spec acceptance criteria):
//   main write_file: first offense warns and proceeds (R1), second denied /
//   child allowed; edit caps warn once per rule then deny + steer-unlock;
//   !direct bypasses once; 4th identical call denied; foreign-held reservation
//   refused with holder named; commit denied without a fresh marker and
//   allowed with one; the settle hook runs verification.command.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allowed, denied, fixture, hook } from "./helpers.mjs";

const CONFIG = {
	delegation: { mode: "enforce" },
	verification: { command: "node -e \"process.exit(0)\"" },
	reservations: { "src/**": "fixture-holder" },
};

test("live smoke: delegation core behaves per scenario in a fixture project", () => {
	const fx = fixture("smoke", { config: CONFIG, git: true });
	const GATE = "parent-gate.mjs";
	const T = (id) => ({ turn_id: id });

	// 1. main-session write_file: first offense warns and proceeds (R1), the second
	//    is denied; the child (parent_session_id) is always allowed.
	const w1 = hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/new.ts", content: "x" }, ...T("t1") });
	assert.equal(w1.json.decision, undefined, "first write proceeds with a steering warning");
	assert.match(w1.json.system_message, /my-agent-vibe:coder/);
	denied(hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/new2.ts", content: "x" }, ...T("t1") }), /my-agent-vibe:coder/);
	allowed(hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/new.ts", content: "x" }, parent_session_id: "child-1", ...T("t1") }));

	// 2. edit caps with the per-rule soft first offense: unread, line cap and file
	//    cap each warn once per turn, then deny.
	const unread1 = hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" }, ...T("t2") });
	assert.equal(unread1.json.decision, undefined, "first unread edit warns");
	assert.match(unread1.json.system_message, /unread file/);
	denied(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/other.ts", old_string: "a", new_string: "b" }, ...T("t2") }), /unread file/);
	hook(fx, GATE, { hook_event_name: "post_tool", tool_name: "file_system.read_file", tool_input: { path: "src/a.ts" }, tool_status: "success", ...T("t2") });
	hook(fx, GATE, { hook_event_name: "post_tool", tool_name: "file_system.read_file", tool_input: { path: "src/b.ts" }, tool_status: "success", ...T("t2") });
	hook(fx, GATE, { hook_event_name: "post_tool", tool_name: "file_system.read_file", tool_input: { path: "src/c.ts" }, tool_status: "success", ...T("t2") });
	hook(fx, GATE, { hook_event_name: "post_tool", tool_name: "file_system.read_file", tool_input: { path: "src/d.ts" }, tool_status: "success", ...T("t2") });
	allowed(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" }, ...T("t2") }));
	const big = Array.from({ length: 21 }, (_, i) => `line${i}`).join("\n");
	const big1 = hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/b.ts", old_string: "x", new_string: big }, ...T("t2") });
	assert.equal(big1.json.decision, undefined, "first over-line edit warns");
	assert.match(big1.json.system_message, /21 lines/);
	denied(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/c.ts", old_string: "x", new_string: big }, ...T("t2") }), /21 lines/);
	// F1 (ticket 08): the turn's line total is already over the cap, so a further
	// small edit hard-denies instead of reaching the file-cap rule.
	denied(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/c.ts", old_string: "x", new_string: "y" }, ...T("t2") }), /my-agent-vibe:coder/);
	// A fresh turn resets both budgets; the file-cap rule gets its own warn-once there.
	allowed(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" }, ...T("t2b") }));
	allowed(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/b.ts", old_string: "x", new_string: "y" }, ...T("t2b") }));
	const cap1 = hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/c.ts", old_string: "x", new_string: "y" }, ...T("t2b") });
	assert.equal(cap1.json.decision, undefined, "file-cap first offense warns on the 3rd file (default cap 2)");
	assert.match(cap1.json.system_message, /at most 2 file/);
	denied(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/d.ts", old_string: "x", new_string: "y" }, ...T("t2b") }), /at most 2 file/);

	// 3. two steer tools unlock editing for the turn (agents_spawn does not count).
	hook(fx, GATE, { tool_name: "agents_spawn", tool_input: { config_name: "my-agent-vibe:coder" }, ...T("t3") });
	hook(fx, GATE, { tool_name: "agents.send_message", tool_input: { session_id: "child-1", message: "go" }, ...T("t3") });
	hook(fx, GATE, { tool_name: "agents.interrupt", tool_input: { session_id: "child-1" }, ...T("t3") });
	allowed(hook(fx, GATE, { tool_name: "file_system.edit", tool_input: { file_path: "src/unread.ts", old_string: "x", new_string: big }, ...T("t3") }));

	// 4. !direct bypasses the guardrails once (this turn only).
	const direct = hook(fx, "delegation-direct.mjs", { hook_event_name: "pre_agent", agent_name: "default", prompt: "!DIRECT patch it", ...T("t4") });
	assert.equal(direct.json.hook_specific_output.prompt, "patch it");
	allowed(hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/direct.ts", content: "x" }, ...T("t4") }));
	const w5 = hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/direct2.ts", content: "x" }, ...T("t5") });
	assert.equal(w5.json.decision, undefined, "after the bypass turn the first write warns again (R1)");
	assert.match(w5.json.system_message, /Delegation is enforced/);
	denied(hook(fx, GATE, { tool_name: "file_system.write_file", tool_input: { file_path: "src/direct3.ts", content: "x" }, ...T("t5") }), /Delegation is enforced/);

	// 5. loop breaker: the 4th identical call in the window is denied.
	for (let i = 1; i <= 3; i += 1) allowed(hook(fx, "delegation-loop-breaker.mjs", { tool_name: "file_system.bash", tool_input: { command: "git status" }, ...T("t6") }));
	denied(hook(fx, "delegation-loop-breaker.mjs", { tool_name: "file_system.bash", tool_input: { command: "git status" }, ...T("t6") }), /4th identical call/);

	// 6. reserve lock: session A holds src/**; session B is refused, holder named.
	allowed(hook(fx, "delegation-reserve-lock.mjs", { tool_name: "file_system.write_file", tool_input: { file_path: "src/lock.ts", content: "x" }, session_id: "sess-A", ...T("t7") }));
	denied(
		hook(fx, "delegation-reserve-lock.mjs", { tool_name: "file_system.write_file", tool_input: { file_path: "src/other.ts", content: "x" }, session_id: "sess-B", ...T("t7") }),
		/reserved by fixture-holder \(session sess-A/,
	);

	// 7. commit gate: denied while the last edit is newer than the verify marker.
	hook(fx, "delegation-commit-gate.mjs", { hook_event_name: "post_tool", tool_name: "file_system.edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" }, tool_status: "success", ...T("t8") });
	denied(hook(fx, "delegation-commit-gate.mjs", { tool_name: "file_system.bash", tool_input: { command: "git commit -m x" }, ...T("t8") }), /Commit gate/);
	allowed(hook(fx, "delegation-commit-gate.mjs", { tool_name: "file_system.bash", tool_input: { command: "git status" }, ...T("t8") }), "read-only git still passes");

	// 8. settle hook runs verification.command, writes the marker, commit is allowed.
	allowed(hook(fx, "delegation-settle-verify.mjs", { hook_event_name: "post_agent", agent_name: "default", response_text: "done", ...T("t9") }));
	allowed(hook(fx, "delegation-commit-gate.mjs", { tool_name: "file_system.bash", tool_input: { command: "git add -A && git commit -m x" }, ...T("t9") }));
});

test("live smoke: a failing verification.command denies settlement", () => {
	const fx = fixture("smoke-fail", { config: { verification: { command: "node -e \"console.error('nope'); process.exit(2)\"" } }, git: true });
	denied(
		hook(fx, "delegation-settle-verify.mjs", { hook_event_name: "post_agent", agent_name: "default", response_text: "done" }),
		/Settlement verification failed[\s\S]*nope/,
	);
});
