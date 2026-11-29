// Tests for delegation-commit-gate.mjs (R9): with verification.command
// configured, git commit / git push / gh pr create / gh pr merge are denied
// unless a verify marker in PLUGIN_DATA is newer than the last recorded edit
// (post_tool on write_file/edit). Read-only git and non-commit commands pass;
// no configured command or no edits yet also pass.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { allowed, denied, fixture, hook } from "./helpers.mjs";

const GATE = "delegation-commit-gate.mjs";
const WITH_VERIFY = { verification: { command: "node -e \"process.exit(0)\"" } };

const bash = (command, extra = {}) => ({ tool_name: "file_system.bash", tool_input: { command }, ...extra });
const editPost = (extra = {}) => ({
	hook_event_name: "post_tool",
	tool_name: "file_system.edit",
	tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
	tool_status: "success",
	tool_output: {},
	...extra,
});

const marker = (fx, session = "sess-main") =>
	JSON.parse(readFileSync(join(fx.data, "state", `${session}.json`), "utf8")).verifyMarkerAt;

test("commit/push/gh-pr are denied after an edit without a fresh verify marker", () => {
	const fx = fixture("deny", { config: WITH_VERIFY });
	hook(fx, GATE, editPost()); // records lastEditAt
	for (const command of ["git commit -m x", "git add a && git commit -m x", "git push", "gh pr create --fill", "gh pr merge 12"]) {
		denied(hook(fx, GATE, bash(command)), /Commit gate/, command);
	}
	const reason = denied(hook(fx, GATE, bash("git commit -m x")), /process\.exit\(0\)/);
	assert.match(reason, /verify marker/);
});

test("read-only git and unrelated commands pass even with edits outstanding", () => {
	const fx = fixture("readonly", { config: WITH_VERIFY });
	hook(fx, GATE, editPost());
	for (const command of ["git status", "git log --oneline", "git diff", "gh pr list", "ls", "npm test"]) {
		allowed(hook(fx, GATE, bash(command)), command);
	}
});

test("a verify marker newer than the last edit allows the commit", () => {
	const fx = fixture("marker", { config: WITH_VERIFY });
	hook(fx, GATE, editPost());
	denied(hook(fx, GATE, bash("git commit -m x")));
	// simulate delegation-settle-verify having succeeded after the edit
	hook(fx, "delegation-settle-verify.mjs", {
		hook_event_name: "post_agent",
		agent_name: "default",
		response_text: "done",
	});
	assert.ok(marker(fx) > 0, "the settle hook wrote the marker");
	allowed(hook(fx, GATE, bash("git commit -m x")));
	allowed(hook(fx, GATE, bash("git push")));
});

test("an edit after the marker re-arms the gate", () => {
	const fx = fixture("rearm", { config: WITH_VERIFY });
	hook(fx, "delegation-settle-verify.mjs", { hook_event_name: "post_agent", agent_name: "default", response_text: "ok" });
	hook(fx, GATE, editPost());
	denied(hook(fx, GATE, bash("git commit -m x")), /Commit gate/);
});

test("without verification.command, or with no recorded edits, commits pass", () => {
	const fxNoCmd = fixture("nocmd", { config: {} });
	hook(fxNoCmd, GATE, editPost());
	allowed(hook(fxNoCmd, GATE, bash("git commit -m x")));

	const fxNoEdit = fixture("noedit", { config: WITH_VERIFY });
	allowed(hook(fxNoEdit, GATE, bash("git commit -m x")), "nothing edited yet: nothing to verify");
});

test("a failed post_tool edit does not move lastEditAt; state is keyed by the ROOT session", () => {
	const fx = fixture("failed-edit", { config: WITH_VERIFY });
	hook(fx, GATE, { ...editPost(), tool_status: "failure", tool_error: "boom" });
	allowed(hook(fx, GATE, bash("git commit -m x")), "a failed edit is not a recorded edit");

	// A child (coder) edit arms the gate for the whole root session, like pi
	// tracking parent + child edits: the main session's commit is denied too,
	// until a settle-verify marker newer than the edit exists.
	hook(fx, GATE, editPost({ session_id: "sess-child", parent_session_id: "sess-main" }));
	denied(hook(fx, GATE, bash("git commit -m x", { session_id: "sess-main" })), /Commit gate/, "child edit armed the root session's gate");
	denied(hook(fx, GATE, bash("git commit -m x", { session_id: "sess-child", parent_session_id: "sess-main" })), /Commit gate/);
	hook(fx, "delegation-settle-verify.mjs", { hook_event_name: "post_agent", agent_name: "default", response_text: "ok", session_id: "sess-main" });
	allowed(hook(fx, GATE, bash("git commit -m x", { session_id: "sess-main" })), "a fresh root verify marker re-opens the commit");
});
