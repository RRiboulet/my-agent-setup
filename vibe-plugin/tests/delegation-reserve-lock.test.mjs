// Tests for delegation-reserve-lock.mjs (R8): a write_file/edit on a path
// matching a configured `reservations` glob is refused when another live
// session (different root) holds the heartbeat lock under
// `<git common dir>/vibe-locks/`, and the denial names the holder. The writing
// session claims/refreshes the lock itself; sessions sharing a root (main +
// subagents) never conflict; workspace.reserveOverride is the escape hatch;
// expired heartbeats are free; workspace.lockScope "repo" matches
// repo-relative paths.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { allowed, denied, fixture, hook } from "./helpers.mjs";

const LOCK = "delegation-reserve-lock.mjs";
const RESERVED = { reservations: { "src/**": "holder-main" } };

const write = (filePath, extra = {}) => ({
	tool_name: "file_system.write_file",
	tool_input: { file_path: filePath, content: "x" },
	...extra,
});

function locksDir(fx) {
	return join(fx.cwd, ".git", "vibe-locks");
}

test("a write to a reserved path claims the lock and passes for the claiming session", () => {
	const fx = fixture("claim", { config: RESERVED, git: true });
	allowed(hook(fx, LOCK, write("src/a.ts")));
	const files = readdirSync(locksDir(fx));
	assert.equal(files.length, 1, "one heartbeat file for the matched glob");
	const lock = JSON.parse(readFileSync(join(locksDir(fx), files[0]), "utf8"));
	assert.equal(lock.holder, "holder-main");
	assert.equal(lock.sessionId, "sess-main");
	assert.equal(lock.rootId, "sess-main");
	assert.ok(lock.heartbeatAt > 0);
	// refreshing: a second write by the same root is still allowed
	allowed(hook(fx, LOCK, write("src/b.ts")));
});

test("a foreign live session's claim is refused and the holder is named", () => {
	const fx = fixture("foreign", { config: RESERVED, git: true });
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-A" }));
	const reason = denied(
		hook(fx, LOCK, write("src/b.ts", { session_id: "sess-B" })),
		/reserved by holder-main \(session sess-A/,
	);
	assert.match(reason, /src\/\*\*/);
	assert.match(reason, /reserveOverride/, "the reason names the escape hatch");
});

test("a subagent sharing the parent's root never conflicts with the parent's claim", () => {
	const fx = fixture("child", { config: RESERVED, git: true });
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-main" }));
	allowed(hook(fx, LOCK, write("src/child.ts", { session_id: "sess-child", parent_session_id: "sess-main" })));
});

test("an expired heartbeat is free (TTL honoured)", () => {
	const fx = fixture("stale", { config: RESERVED, git: true });
	// sess-A claims with a 1 ms TTL; by the time sess-B's hook runs, the claim is stale.
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-A" }), { env: { MAV_LOCK_TTL_MS: "1" } });
	allowed(hook(fx, LOCK, write("src/b.ts", { session_id: "sess-B" }), { env: { MAV_LOCK_TTL_MS: "1" } }), "stale claim does not block");
});

test("paths outside the reservation globs are untouched; non-git projects fail open", () => {
	const fx = fixture("outside", { config: RESERVED, git: true });
	allowed(hook(fx, LOCK, write("README.md")));
	assert.equal(existsSync(locksDir(fx)), false, "no lock is written for unmatched paths");

	const fxNoGit = fixture("nogit", { config: RESERVED, git: false });
	allowed(hook(fxNoGit, LOCK, write("src/a.ts")));
});

test("workspace.reserveOverride is the config escape hatch", () => {
	const fx = fixture("override", { config: { reservations: { "src/**": "holder-main" }, workspace: { reserveOverride: true } }, git: true });
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-A" }));
	allowed(hook(fx, LOCK, write("src/b.ts", { session_id: "sess-B" })), "override skips the check entirely");
});

test("lockScope repo matches repository-relative paths across worktrees", () => {
	const fx = fixture("repo-scope", { config: { reservations: { "src/**": "holder-main" }, workspace: { lockScope: "repo" } }, git: true });
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-A" }));
	denied(hook(fx, LOCK, write("src/deep/b.ts", { session_id: "sess-B" })), /reserved by holder-main/);
	allowed(hook(fx, LOCK, write("docs/c.md", { session_id: "sess-B" })));
});

test("edit on a reserved path is gated the same way as write_file", () => {
	const fx = fixture("edit", { config: RESERVED, git: true });
	hook(fx, LOCK, write("src/a.ts", { session_id: "sess-A" }));
	denied(
		hook(fx, LOCK, { tool_name: "file_system.edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" }, session_id: "sess-B" }),
		/reserved by holder-main/,
	);
});
