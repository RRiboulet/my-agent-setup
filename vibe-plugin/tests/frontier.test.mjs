// Tests for vibe-plugin/skills/orchestrate/scripts/frontier.mjs.
//
// The frontier calculator is the wave dispatcher's only view of the ticket
// graph, and the contract is the process: an exit code (0 = graph valid, 1 =
// cycles or dangling blockers) and the JSON the skill parses. So every test
// spawns the script against a scratch tickets directory rather than importing
// its internals — the /to-tickets contract it reads (frontmatter `status` and
// `blocked-by`, ids as filename stems) is a file format, and the test asserts
// what the skill would actually receive.
//
// The matrices: the ready frontier, cycle detection, dangling blockers,
// done-releases-dependent, and numeric-id resolution (blocked-by ["01"]
// matching 01-title.md), plus the bundled example set so the shipped examples
// cannot drift from what the frontier expects of them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const FRONTIER = path.join(PLUGIN_ROOT, "skills", "orchestrate", "scripts", "frontier.mjs");
const EXAMPLES = path.join(PLUGIN_ROOT, "examples", "tickets");

const scratchRoots = [];

after(() => {
	for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/**
 * A scratch tickets dir. `tickets` maps a filename ("01-schema.md") to its
 * frontmatter block; the body is filler — the calculator never reads past the
 * frontmatter except for the title.
 */
function ticketsDir(label, tickets) {
	const root = mkdtempSync(path.join(os.tmpdir(), `frontier-${label}-`));
	scratchRoots.push(root);
	for (const [file, frontmatter] of Object.entries(tickets)) {
		writeFileSync(path.join(root, file), `---\n${frontmatter}\n---\n\n# ${file.replace(/\.md$/, "")}\n`);
	}
	return root;
}

/** Run the calculator against `dir` and parse its JSON. */
function frontier(dir) {
	const result = spawnSync(process.execPath, [FRONTIER, "--dir", dir, "--json"], {
		encoding: "utf8",
		timeout: 60_000,
	});
	assert.equal(result.stderr, "", `frontier wrote stderr: ${result.stderr}`);
	return {
		code: result.status,
		json: result.stdout ? JSON.parse(result.stdout) : null,
	};
}

// ---------------------------------------------------------------------------
// The ready frontier
// ---------------------------------------------------------------------------

test("the ready frontier holds the unblocked tickets and names what the rest wait on", () => {
	const dir = ticketsDir("ready", {
		"01-schema.md": 'status: ready\nblocked-by: []',
		"02-api.md": 'status: ready\nblocked-by: ["01"]',
		"03-ui.md": 'status: ready\nblocked-by: ["01"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0, `graph must be valid: ${JSON.stringify(json)}`);
	assert.deepEqual(json.errors, []);
	assert.deepEqual(json.ready.map((t) => t.id), ["01-schema"]);
	assert.deepEqual(json.active, []);
	assert.deepEqual(json.blocked, [
		{ id: "02-api", waitingOn: ["01-schema"] },
		{ id: "03-ui", waitingOn: ["01-schema"] },
	]);
	assert.deepEqual(json.done, []);
});

test("a missing status means ready, so tickets without frontmatter values still dispatch", () => {
	const dir = ticketsDir("default-status", {
		"01-schema.md": "blocked-by: []",
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0);
	assert.deepEqual(json.ready.map((t) => t.id), ["01-schema"]);
});

test("an active ticket is neither ready nor blocked, and an empty dir is a valid empty graph", () => {
	const dir = ticketsDir("active", {
		"01-schema.md": 'status: implementing\nblocked-by: []',
		"02-api.md": 'status: ready_to_commit\nblocked-by: ["01"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0);
	assert.deepEqual(json.ready, []);
	assert.deepEqual(json.active, ["01-schema", "02-api"]);
	assert.deepEqual(json.blocked, []);

	const empty = ticketsDir("empty", {});
	const emptyResult = frontier(empty);
	assert.equal(emptyResult.code, 0);
	assert.deepEqual(emptyResult.json.ready, []);
	assert.deepEqual(emptyResult.json.blocked, []);
	assert.deepEqual(emptyResult.json.done, []);
});

// ---------------------------------------------------------------------------
// Invalid graphs: cycles and dangling blockers
// ---------------------------------------------------------------------------

test("a dependency cycle exits 1 and names the cycle", () => {
	const dir = ticketsDir("cycle", {
		"01-first.md": 'status: ready\nblocked-by: ["02"]',
		"02-second.md": 'status: ready\nblocked-by: ["01"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 1, "a cycle must fail the graph");
	assert.equal(json.errors.length, 1);
	assert.match(json.errors[0], /^dependency cycle: /);
	assert.match(json.errors[0], /01-first/);
	assert.match(json.errors[0], /02-second/);
});

test("a dangling blocker exits 1 and names the unknown id", () => {
	const dir = ticketsDir("dangling", {
		"01-schema.md": 'status: ready\nblocked-by: ["99"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 1, "a dangling blocker must fail the graph");
	assert.equal(json.errors.length, 1);
	assert.equal(json.errors[0], 'ticket 01-schema is blocked by unknown ticket "99" (dangling blocker)');
});

// ---------------------------------------------------------------------------
// done releases dependents
// ---------------------------------------------------------------------------

test("a done ticket releases its dependents into the ready frontier", () => {
	const dir = ticketsDir("done-releases", {
		"01-schema.md": 'status: done\nblocked-by: []',
		"02-api.md": 'status: ready\nblocked-by: ["01"]',
		"03-ui.md": 'status: ready\nblocked-by: ["02"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0);
	assert.deepEqual(json.done, ["01-schema"]);
	assert.deepEqual(json.ready.map((t) => t.id), ["02-api"]);
	assert.deepEqual(json.blocked, [{ id: "03-ui", waitingOn: ["02-api"] }]);
});

test("merged releases dependents too, and blocked tickets report themselves as blocked", () => {
	const dir = ticketsDir("merged-blocked", {
		"01-schema.md": 'status: merged\nblocked-by: []',
		"02-api.md": 'status: ready\nblocked-by: ["01"]',
		"03-ui.md": 'status: blocked\nblocked-by: []',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0);
	assert.deepEqual(json.done, ["01-schema"]);
	assert.deepEqual(json.ready.map((t) => t.id), ["02-api"]);
	assert.deepEqual(json.blocked, [{ id: "03-ui", waitingOn: ["(marked blocked)"] }]);
});

// ---------------------------------------------------------------------------
// Numeric-id resolution
// ---------------------------------------------------------------------------

test("a numeric blocked-by id resolves to the full filename stem", () => {
	// /to-tickets writes ids like ["01"] while naming files 01-title.md; the
	// calculator must map the number onto the stem, or every wave built from
	// those tickets sees its own dependents as dangling.
	const dir = ticketsDir("numeric", {
		"01-login-schema.md": 'status: ready\nblocked-by: []',
		"02-login-endpoint.md": 'status: ready\nblocked-by: ["01"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 0, `numeric id must resolve, not dangle: ${JSON.stringify(json.errors)}`);
	assert.deepEqual(json.ready.map((t) => t.id), ["01-login-schema"]);
	assert.deepEqual(json.blocked, [{ id: "02-login-endpoint", waitingOn: ["01-login-schema"] }]);
});

test("a scalar blocked-by id still blocks its dependent", () => {
	// A hand-edited ticket may write `blocked-by: 01` (or `"01"`) instead of
	// the array form; dropping that value would dispatch the dependent early.
	for (const value of ["01", '"01"']) {
		const dir = ticketsDir(`scalar-${value.replace(/[^a-z0-9]/gi, "")}`, {
			"01-login-schema.md": 'status: ready\nblocked-by: []',
			"02-login-endpoint.md": `status: ready\nblocked-by: ${value}`,
		});

		const { code, json } = frontier(dir);
		assert.equal(code, 0, `scalar ${value} must resolve, not dangle: ${JSON.stringify(json.errors)}`);
		assert.deepEqual(json.errors, []);
		assert.deepEqual(json.ready.map((t) => t.id), ["01-login-schema"]);
		assert.deepEqual(json.blocked, [{ id: "02-login-endpoint", waitingOn: ["01-login-schema"] }]);
	}
});

test("a numeric id that matches two stems is an ambiguity error, not a silent pick", () => {
	const dir = ticketsDir("ambiguous", {
		"01-schema.md": 'status: ready\nblocked-by: []',
		"01-api.md": 'status: ready\nblocked-by: []',
		"02-ui.md": 'status: ready\nblocked-by: ["01"]',
	});

	const { code, json } = frontier(dir);
	assert.equal(code, 1);
	assert.ok(json.errors.some((e) => e.includes('numeric ticket id "01" is ambiguous')));
});

// ---------------------------------------------------------------------------
// The bundled example set
// ---------------------------------------------------------------------------

test("the bundled example tickets form a valid graph with one ready ticket", () => {
	// The examples double as the plugin's demo; if they drift into a cycle or
	// a dangling blocker, the README's self-test command fails for users.
	const { code, json } = frontier(EXAMPLES);
	assert.equal(code, 0, `example graph must be valid: ${JSON.stringify(json.errors)}`);
	assert.deepEqual(json.ready.map((t) => t.id), ["01-login-schema"]);
	assert.deepEqual(json.active, []);
	assert.deepEqual(json.blocked, [
		{ id: "02-login-endpoint", waitingOn: ["01-login-schema"] },
		{ id: "03-session-middleware", waitingOn: ["01-login-schema"] },
		{ id: "04-login-e2e", waitingOn: ["02-login-endpoint", "03-session-middleware"] },
	]);
	assert.deepEqual(json.done, []);
});
