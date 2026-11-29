// Tests for delegation-settle-verify.mjs (R10): post_agent on the main session
// runs verification.command in the project cwd; success writes the verify
// marker (PLUGIN_DATA) and passes silently, failure denies with the output
// tail. No command configured → silent. Subagent payloads are ignored.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { allowed, denied, fixture, hook } from "./helpers.mjs";

const SETTLE = "delegation-settle-verify.mjs";
const postAgent = (extra = {}) => ({
	hook_event_name: "post_agent",
	agent_name: "default",
	response_text: "done",
	...extra,
});

const marker = (fx) => {
	try {
		return JSON.parse(readFileSync(join(fx.data, "state", "sess-main.json"), "utf8")).verifyMarkerAt;
	} catch {
		return 0;
	}
};

test("a succeeding verification.command writes the marker and passes silently", () => {
	const fx = fixture("pass", { config: { verification: { command: "node -e \"process.exit(0)\"" } } });
	const out = hook(fx, SETTLE, postAgent());
	assert.equal(out.stdout, "", "silent allow");
	assert.ok(marker(fx) > 0, "verifyMarkerAt was written");
});

test("a failing verification.command denies with the output tail", () => {
	const fx = fixture("fail", { config: { verification: { command: "node -e \"console.error('boom: tests failed'); process.exit(1)\"" } } });
	const reason = denied(hook(fx, SETTLE, postAgent()), /Settlement verification failed/);
	assert.match(reason, /exited 1/);
	assert.match(reason, /boom: tests failed/);
	assert.equal(marker(fx), 0, "no marker on failure");
});

test("no verification.command configured → silent pass, no marker", () => {
	const fx = fixture("nocmd", { config: {} });
	allowed(hook(fx, SETTLE, postAgent()));
	assert.equal(marker(fx), 0);
});

test("the command runs in the project cwd (it can see project files)", () => {
	const fx = fixture("cwd", { config: { verification: { command: "node -e \"require('fs').writeFileSync('verified.txt','ok'); process.exit(0)\"" } } });
	hook(fx, SETTLE, postAgent());
	assert.equal(readFileSync(join(fx.cwd, "verified.txt"), "utf8"), "ok");
});

test("subagent payloads and non-post_agent events are ignored", () => {
	const fx = fixture("child", { config: { verification: { command: "node -e \"process.exit(1)\"" } } });
	allowed(hook(fx, SETTLE, postAgent({ parent_session_id: "child-1" })), "a failing command in a child is not settled");
	allowed(hook(fx, SETTLE, { hook_event_name: "pre_tool", tool_name: "file_system.bash", tool_input: { command: "ls" } }));
});
