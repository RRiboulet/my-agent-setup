// Tests for vibe-plugin/ai.mistral.vibe/agents/*.toml — the plugin's subagent
// profiles.
//
// The CLI validates every agent document against a strict schema (unknown
// keys rejected, `schema_version` required) and drops the agent on any
// validation error, printing only "Failed to load plugin agent: ...". The
// first oracle host smoke (ticket 10, mistral-vibe 3.1.5) caught exactly that:
// all four profiles were dropped because the port had omitted schema_version,
// leaving the dispatcher with no roles. These tests pin the document
// contract the CLI enforces — the key whitelist, required fields, types, and
// length caps — plus this repo's own additions: the four roles ship, and each
// pins its R7 ladder model.
//
// The parser below reads the strict TOML subset the profile files use
// (comments, `key = "basic"`, `key = """multiline"""`, `key = ["array"]`, bare
// integers) and throws on anything else, so a profile that leans on TOML the
// tests cannot read fails loudly instead of validating something unparsed.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENTS_DIR = path.resolve(HERE, "..", "ai.mistral.vibe", "agents");

// The agent-document schema the mistral-vibe CLI enforces, mirrored from
// _PluginAgentDocument in vibe/core/plugins/_native.py: strict, extra keys
// forbidden, these fields only.
const REQUIRED = ["schema_version", "agent_type", "description"];
const ALLOWED_KEYS = new Set([
	"schema_version",
	"agent_type",
	"display_name",
	"description",
	"safety",
	"active_model",
	"instructions",
	"enabled_tools",
	"disabled_tools",
	"tools",
]);
const SAFETY_VALUES = new Set(["safe", "neutral", "destructive", "yolo"]);
const MAX_TOOLS = 128;
const MAX_INSTRUCTIONS = 65_536;

// The model ladder (docs/specs/2026-11-29-mistral-vibe-harness.md): each
// role pins its active_model; the pinned ladder is the contract, not a default.
const LADDER = {
	"coder.toml": "mistral-medium-latest",
	"explore.toml": "deepseek-v4-1-flash-1017",
	"reviewer.toml": "mistral-large-latest",
	"security-reviewer.toml": "mistral-large-latest",
};

/**
 * Parse the TOML subset the profile files use. Returns a flat key → value
 * object (strings, arrays of strings, numbers); throws on any syntax outside
 * the subset, with the file named.
 */
function parseTomlSubset(text, file) {
	const doc = {};
	let open = null; // key of an unterminated """ string
	let pending = "";
	for (const line of text.split(/\r?\n/)) {
		if (open !== null) {
			if (line.endsWith('"""')) {
				doc[open] = pending + line.slice(0, -3);
				open = null;
				pending = "";
			} else {
				pending += `${line}\n`;
			}
			continue;
		}
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const match = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(trimmed);
		if (!match) throw new Error(`${file}: line is outside the parseable TOML subset: ${line}`);
		const [, key, raw] = match;
		if (raw.startsWith('"""')) {
			const body = raw.slice(3);
			if (body.length >= 3 && body.endsWith('"""')) {
				doc[key] = body.slice(0, -3);
			} else {
				open = key;
				pending = body;
			}
			continue;
		}
		if (raw.startsWith("[")) {
			if (!raw.endsWith("]")) throw new Error(`${file}: unterminated array for ${key}`);
			const inner = raw.slice(1, -1).trim();
			doc[key] =
				inner === ""
					? []
					: inner.split(",").map((element) => {
							const quoted = /^"([^"]*)"$/.exec(element.trim());
							if (!quoted) throw new Error(`${file}: non-string array element for ${key}`);
							return quoted[1];
						});
			continue;
		}
		if (raw.startsWith('"')) {
			if (!raw.endsWith('"') || raw.length < 2) throw new Error(`${file}: unterminated string for ${key}`);
			doc[key] = raw.slice(1, -1);
			continue;
		}
		if (/^-?\d+$/.test(raw)) {
			doc[key] = Number(raw);
			continue;
		}
		throw new Error(`${file}: value is outside the parseable TOML subset: ${raw}`);
	}
	if (open !== null) throw new Error(`${file}: unterminated multiline string for ${open}`);
	return doc;
}

const profiles = new Map();
for (const file of readdirSync(AGENTS_DIR).sort()) {
	profiles.set(file, parseTomlSubset(readFileSync(path.join(AGENTS_DIR, file), "utf8"), file));
}

// ---------------------------------------------------------------------------
// The shipped role set
// ---------------------------------------------------------------------------

test("the four role profiles ship, and nothing else rides along", () => {
	assert.deepEqual([...profiles.keys()], Object.keys(LADDER));
});

// ---------------------------------------------------------------------------
// The CLI's agent-document schema
// ---------------------------------------------------------------------------

test("every profile satisfies the agent-document schema that once dropped them", () => {
	for (const [file, doc] of profiles) {
		const unknown = Object.keys(doc).filter((key) => !ALLOWED_KEYS.has(key));
		assert.deepEqual(unknown, [], `${file}: unknown keys would make the CLI drop the agent (extra=forbid)`);

		for (const key of REQUIRED) {
			assert.ok(key in doc, `${file}: ${key} is required; the CLI drops the agent without it`);
		}

		// strict=True in the CLI's model: the integer 1, not the string "1".
		assert.equal(typeof doc.schema_version, "number", `${file}: schema_version must be the integer 1`);
		assert.equal(doc.schema_version, 1, `${file}: schema_version must be 1`);
		assert.equal(doc.agent_type, "subagent", `${file}: agent_type must be "subagent"`);

		assert.equal(typeof doc.description, "string", `${file}: description must be a string`);
		assert.ok(doc.description.length >= 1 && doc.description.length <= 300, `${file}: description must be 1..300 chars`);

		if ("display_name" in doc) {
			assert.equal(typeof doc.display_name, "string", `${file}: display_name must be a string`);
			assert.ok(doc.display_name.length >= 1 && doc.display_name.length <= 100, `${file}: display_name must be 1..100 chars`);
		}
		if ("safety" in doc) {
			assert.ok(SAFETY_VALUES.has(doc.safety), `${file}: safety must be one of ${[...SAFETY_VALUES].join(", ")}`);
		}
		if ("active_model" in doc) {
			assert.equal(typeof doc.active_model, "string", `${file}: active_model must be a string`);
			assert.ok(doc.active_model.length >= 1, `${file}: active_model must be non-empty`);
		}
		if ("instructions" in doc) {
			assert.equal(typeof doc.instructions, "string", `${file}: instructions must be a string`);
			assert.ok(doc.instructions.length <= MAX_INSTRUCTIONS, `${file}: instructions exceed the 65536-char cap`);
		}
		for (const key of ["enabled_tools", "disabled_tools"]) {
			if (!(key in doc)) continue;
			assert.ok(Array.isArray(doc[key]), `${file}: ${key} must be an array`);
			assert.ok(doc[key].length <= MAX_TOOLS, `${file}: ${key} exceeds the 128-entry cap`);
			assert.ok(doc[key].every((name) => typeof name === "string" && name !== ""), `${file}: ${key} entries must be non-empty strings`);
			assert.equal(new Set(doc[key]).size, doc[key].length, `${file}: ${key} entries must be unique`);
		}
	}
});

// ---------------------------------------------------------------------------
// The model ladder
// ---------------------------------------------------------------------------

test("each role pins its ladder model", () => {
	for (const [file, model] of Object.entries(LADDER)) {
		assert.equal(profiles.get(file)?.active_model, model, `${file}: the ladder pins active_model`);
	}
});
