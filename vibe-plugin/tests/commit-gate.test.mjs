// Tests for vibe-plugin/ai.mistral.vibe/scripts/commit-gate.mjs.
//
// The commit gate is the wave's commit discipline: while a wave is active, a
// `git commit` is denied unless some ticket has earned `ready_to_commit` by
// passing review. Its contract is the hook protocol — JSON payload on stdin,
// and either silence (allow / fail open) or a deny decision on stdout, always
// exit 0. So every test spawns the script the way the hook runner spawns it,
// against a scratch project with a real `.vibe/wave.json`, because what is
// being pinned is the fail-open policy: no wave state, a wave without a
// tickets dir, anything unreadable — the gate allows, and a real commit only
// ever blocks a live wave.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "..", "ai.mistral.vibe", "scripts", "commit-gate.mjs");

const scratchRoots = [];

after(() => {
	for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/**
 * A scratch project with a wave state and its tickets dir. `tickets` maps a
 * filename to the status line its frontmatter carries ("" for none).
 */
function project(label, { state, tickets = {} }) {
	const root = mkdtempSync(path.join(os.tmpdir(), `commit-gate-${label}-`));
	scratchRoots.push(root);
	const cwd = path.join(root, "project");
	const ticketsDir = path.join(cwd, "tickets");
	mkdirSync(ticketsDir, { recursive: true });
	for (const [file, status] of Object.entries(tickets)) {
		const frontmatter = status ? `status: ${status}\n` : "";
		writeFileSync(path.join(ticketsDir, file), `---\n${frontmatter}---\n\n# ${file.replace(/\.md$/, "")}\n`);
	}
	if (state !== null) {
		mkdirSync(path.join(cwd, ".vibe"), { recursive: true });
		writeFileSync(path.join(cwd, ".vibe", "wave.json"), JSON.stringify(state));
	}
	return cwd;
}

/** The active wave state used by the deny/allow tests. */
const ACTIVE_WAVE = { active: true, ticketsDir: "tickets", verifyCommand: "npm test", outstanding: 0 };

/** Run the gate on a hook payload; silence means allow. */
function gate(cwd, command) {
	const result = spawnSync(process.execPath, [GATE], {
		input: JSON.stringify({ cwd, tool_input: { command } }),
		encoding: "utf8",
		timeout: 60_000,
	});
	assert.equal(result.status, 0, `the gate never fails the hook run: ${result.stderr}`);
	assert.equal(result.stderr, "", `the gate writes stdout, not stderr: ${result.stderr}`);
	return result.stdout;
}

const COMMIT = "git commit -m x";

test("an active wave with no ready_to_commit ticket denies git commit", () => {
	const cwd = project("deny", { state: ACTIVE_WAVE, tickets: { "01-schema.md": "implementing" } });

	const out = gate(cwd, COMMIT);
	const decision = JSON.parse(out);
	assert.equal(decision.decision, "deny");
	assert.match(decision.reason, /No ticket in tickets has status ready_to_commit/);
	assert.match(decision.reason, /set active: false in \.vibe\/wave\.json/);
});

test("git commit under a -C flag is still a commit for the gate", () => {
	// The wave skill commits with explicit paths; the regex must see through
	// `git -C <dir> commit` while leaving read-only subcommands alone.
	const cwd = project("deny-flag", { state: ACTIVE_WAVE, tickets: { "01-schema.md": "ready" } });

	const relative = JSON.parse(gate(cwd, "git -C . commit -m x"));
	assert.equal(relative.decision, "deny");
	const absolute = JSON.parse(gate(cwd, `git -C ${JSON.stringify(cwd)} commit -m x`));
	assert.equal(absolute.decision, "deny");
});

test("nested-shell, env-prefixed and xargs commits are still commits for the gate", () => {
	// A compound command can reach git commit without a shell control operator
	// directly before `git`; the gate must still see it mid-wave.
	const cwd = project("deny-wrapped", { state: ACTIVE_WAVE, tickets: { "01-schema.md": "implementing" } });

	for (const command of [
		"sh -c 'git commit -m x'",
		"GIT_DIR=. git commit -m x",
		"xargs git commit -m x",
	]) {
		const out = gate(cwd, command);
		assert.notEqual(out, "", `the gate allowed a wrapped commit: ${command}`);
		assert.equal(JSON.parse(out).decision, "deny", `expected a deny for: ${command}`);
	}

	// The wider boundary must not catch read-only uses or unrelated tools.
	assert.equal(gate(cwd, "git log --grep=commit --oneline -5"), "");
	assert.equal(gate(cwd, "git status"), "");
});

test("an active wave with a ready_to_commit ticket allows the commit, silently", () => {
	const cwd = project("allow", {
		state: ACTIVE_WAVE,
		tickets: { "01-schema.md": "implementing", "02-api.md": "ready_to_commit" },
	});

	assert.equal(gate(cwd, COMMIT), "", "an allowed commit must be silence, not a decision");
});

test("read-only git commands pass even mid-wave with nothing ready to commit", () => {
	// `git log --grep=commit` contains the word commit but changes no history;
	// denying it would stall the wave's own review step.
	const cwd = project("readonly", { state: ACTIVE_WAVE, tickets: { "01-schema.md": "implementing" } });

	assert.equal(gate(cwd, "git log --grep=commit --oneline -5"), "");
	assert.equal(gate(cwd, "git status"), "");
	assert.equal(gate(cwd, "node tools/run-checks.mjs"), "");
});

test("no wave state at all fails open", () => {
	const cwd = project("no-state", { state: null, tickets: { "01-schema.md": "implementing" } });

	assert.equal(gate(cwd, COMMIT), "");
});

test("an inactive or malformed wave fails open", () => {
	const finished = project("inactive", {
		state: { ...ACTIVE_WAVE, active: false },
		tickets: { "01-schema.md": "implementing" },
	});
	assert.equal(gate(finished, COMMIT), "");

	// A wave state without a ticketsDir string cannot be evaluated: allow.
	const bare = project("bare", { state: { active: true } });
	assert.equal(gate(bare, COMMIT), "");
});

test("an unreadable tickets dir fails open", () => {
	const cwd = project("unreadable", { state: ACTIVE_WAVE, tickets: {} });
	// Point the wave at a dir that does not exist: the gate must not deny a
	// commit it cannot ground in ticket state.
	const statePath = path.join(cwd, ".vibe", "wave.json");
	writeFileSync(statePath, JSON.stringify({ ...ACTIVE_WAVE, ticketsDir: "tickets-missing" }));

	assert.equal(gate(cwd, COMMIT), "");
});

test("a payload without a command is allowed", () => {
	const cwd = project("no-command", { state: ACTIVE_WAVE, tickets: { "01-schema.md": "implementing" } });

	const result = spawnSync(process.execPath, [GATE], {
		input: JSON.stringify({ cwd, tool_input: {} }),
		encoding: "utf8",
		timeout: 60_000,
	});
	assert.equal(result.status, 0);
	assert.equal(result.stdout, "");
});
