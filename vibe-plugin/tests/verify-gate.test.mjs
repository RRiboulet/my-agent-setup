// Tests for vibe-plugin/ai.mistral.vibe/scripts/verify-gate.mjs.
//
// The verify gate is the wave's settlement gate: a post_agent hook that parks
// (allows, silently) while children are outstanding or any ticket is still
// open, and only at the settle boundary — every ticket terminal — runs the
// wave's verifyCommand, denying settlement with the output tail when it
// fails. Its contract is the hook protocol: JSON payload on stdin, silence or
// a deny decision on stdout, always exit 0, and fail-open on anything it
// cannot evaluate. Every test spawns the script the way the hook runner
// spawns it, against a scratch project whose verifyCommand is a real script
// file, because the tail that lands in the deny reason is the feedback the
// next turn actually receives.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "..", "ai.mistral.vibe", "scripts", "verify-gate.mjs");

const scratchRoots = [];

after(() => {
	for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/**
 * A scratch project with a wave state and its tickets dir. `tickets` maps a
 * filename to the status line its frontmatter carries ("" for none, which the
 * gate reads as ready, i.e. open).
 */
function project(label, { state, tickets = {} }) {
	const root = mkdtempSync(path.join(os.tmpdir(), `verify-gate-${label}-`));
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

/** Run the gate on a hook payload; silence means allow or park. */
function gate(cwd, extra = {}) {
	const result = spawnSync(process.execPath, [GATE], {
		input: JSON.stringify({ cwd, ...extra }),
		encoding: "utf8",
		timeout: 60_000,
	});
	assert.equal(result.status, 0, `the gate never fails the hook run: ${result.stderr}`);
	assert.equal(result.stderr, "", `the gate writes stdout, not stderr: ${result.stderr}`);
	return result.stdout;
}

const SETTLED_WAVE = { active: true, ticketsDir: "tickets", verifyCommand: "node pass.js", outstanding: 0 };

/** A verifyCommand that fails with a numbered stdout, so the tail is checkable. */
function writeFailingCommand(cwd, exitCode = 3) {
	writeFileSync(
		path.join(cwd, "fail.js"),
		`for (let i = 1; i <= 30; i++) console.log("out-" + String(i).padStart(2, "0"));\nprocess.exit(${exitCode});\n`,
	);
}

test("parks while any ticket is still open, without running verifyCommand", () => {
	const cwd = project("open-ticket", {
		state: SETTLED_WAVE,
		tickets: { "01-schema.md": "done", "02-api.md": "ready" },
	});

	assert.equal(gate(cwd), "", "an open ticket must park, silently");
});

test("a stray non-ticket file beside the tickets does not park the gate", () => {
	const cwd = project("stray-file", {
		state: { ...SETTLED_WAVE, verifyCommand: "node fail.js" },
		tickets: { "01-schema.md": "done" },
	});
	writeFailingCommand(cwd, 3);
	// A README with no frontmatter block is not a ticket: the gate must reach
	// the settle boundary and run verifyCommand despite it. Before the skip,
	// this file read as "ready" and parked the gate forever.
	writeFileSync(path.join(cwd, "tickets", "README.md"), "# Notes\n\nNot a ticket; no frontmatter.\n");

	const decision = JSON.parse(gate(cwd));
	assert.equal(decision.decision, "deny", "the settle boundary must be reached despite the stray file");
	assert.match(decision.reason, /Wave verification failed \(exit 3\)/);
});

test("parks while children are outstanding, even with every ticket terminal", () => {
	const cwd = project("outstanding", {
		state: { ...SETTLED_WAVE, outstanding: 1 },
		tickets: { "01-schema.md": "done", "02-api.md": "done" },
	});

	assert.equal(gate(cwd), "", "outstanding children must park the settlement");
});

test("denies settlement when verifyCommand fails, with the exit code and the output tail", () => {
	const cwd = project("failing", {
		state: { ...SETTLED_WAVE, verifyCommand: "node fail.js" },
		tickets: { "01-schema.md": "done", "02-api.md": "done" },
	});
	writeFailingCommand(cwd, 3);

	const decision = JSON.parse(gate(cwd));
	assert.equal(decision.decision, "deny");
	assert.match(decision.reason, /Wave verification failed \(exit 3\): node fail\.js/);
	assert.match(decision.reason, /Fix the failures or mark the ticket blocked/);
	// The tail is the last 25 non-empty lines: out-30 made it, out-05 did not.
	assert.match(decision.reason, /out-30/);
	assert.doesNotMatch(decision.reason, /out-05/);
});

test("denies when verifyCommand cannot even run, with its exit code", () => {
	const cwd = project("missing-script", {
		state: { ...SETTLED_WAVE, verifyCommand: "node slow.js" },
		tickets: { "01-schema.md": "done" },
	});
	// slow.js does not exist: node exits non-zero with a stderr line. The
	// 240s ETIMEDOUT branch of the same deny path is documented but not tested
	// here — pinning it would cost the suite four minutes for a message shape.
	const decision = JSON.parse(gate(cwd));
	assert.equal(decision.decision, "deny");
	assert.match(decision.reason, /Wave verification failed \(exit \d+\): node slow\.js/);
});

test("allows settlement, silently, when verifyCommand passes", () => {
	const cwd = project("passing", {
		state: SETTLED_WAVE,
		tickets: { "01-schema.md": "done", "02-api.md": "done" },
	});
	writeFileSync(path.join(cwd, "pass.js"), 'console.log("ok");\n');

	assert.equal(gate(cwd), "");
});

test("blocked and merged tickets are terminal: the wave settles with them", () => {
	const cwd = project("terminal", {
		state: SETTLED_WAVE,
		tickets: { "01-schema.md": "done", "02-api.md": "merged", "03-ui.md": "blocked" },
	});
	writeFileSync(path.join(cwd, "pass.js"), 'console.log("ok");\n');

	assert.equal(gate(cwd), "", "a wave with blocked tickets still settles on a green verifyCommand");
});

test("no wave state fails open", () => {
	const cwd = project("no-state", { state: null, tickets: { "01-schema.md": "ready" } });

	assert.equal(gate(cwd), "");
});

test("an inactive wave fails open", () => {
	const cwd = project("inactive", {
		state: { ...SETTLED_WAVE, active: false },
		tickets: { "01-schema.md": "ready" },
	});

	assert.equal(gate(cwd), "");
});

test("an unreadable tickets dir fails open instead of denying settlement", () => {
	const cwd = project("unreadable", {
		state: { ...SETTLED_WAVE, ticketsDir: "tickets-missing" },
		tickets: { "01-schema.md": "done" },
	});

	assert.equal(gate(cwd), "");
});

test("a wave with no verifyCommand, and a payload that is not JSON, fail open", () => {
	const noCommand = project("no-command", {
		state: { ...SETTLED_WAVE, verifyCommand: "" },
		tickets: { "01-schema.md": "done" },
	});
	assert.equal(gate(noCommand), "");

	const garbage = spawnSync(process.execPath, [GATE], { input: "not json", encoding: "utf8", timeout: 60_000 });
	assert.equal(garbage.status, 0);
	assert.equal(garbage.stdout, "");
});
