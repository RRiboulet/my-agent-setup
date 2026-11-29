// Tests for delegation-direct.mjs (R6): a case-insensitive !direct prefix on
// the main session's prompt is stripped via a `prompt` rewrite and recorded as
// a one-shot marker (PLUGIN_DATA, session+turn) that the parent gate consumes.
// Prompts without the prefix pass untouched; subagent payloads are ignored.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { ENFORCE, fixture, hook } from "./helpers.mjs";

const DIRECT = "delegation-direct.mjs";
const preAgent = (prompt, extra = {}) => ({
	hook_event_name: "pre_agent",
	agent_name: "default",
	prompt,
	...extra,
});

test("a !direct prefix is stripped from the prompt and marks the turn", () => {
	const fx = fixture("strip", { config: ENFORCE });
	const out = hook(fx, DIRECT, preAgent("!direct fix the typo in README"));
	assert.equal(out.json.hook_specific_output.prompt, "fix the typo in README");

	const state = JSON.parse(readFileSync(join(fx.data, "state", "sess-main.json"), "utf8"));
	assert.equal(state.turn.directBypass, true);
	assert.equal(state.turnId, "turn-1");
});

test("the prefix match is case-insensitive and needs a word boundary", () => {
	const fx = fixture("case", { config: ENFORCE });
	assert.equal(hook(fx, DIRECT, preAgent("!DIRECT do it")).json.hook_specific_output.prompt, "do it");
	assert.equal(hook(fx, DIRECT, preAgent("!Direct   spaced")).json.hook_specific_output.prompt, "spaced");
	assert.equal(hook(fx, DIRECT, preAgent("!direct")).json.hook_specific_output.prompt, "");

	const noMatch = hook(fx, DIRECT, preAgent("please !direct this file"));
	assert.equal(noMatch.stdout, "", "the prefix must lead the prompt");
	const glued = hook(fx, DIRECT, preAgent("!directly edit it"));
	assert.equal(glued.stdout, "", "!directly is not the prefix");
});

test("the marker is one-shot per turn: a new turn_id resets it", () => {
	const fx = fixture("oneshot", { config: ENFORCE });
	hook(fx, DIRECT, preAgent("!direct go", { turn_id: "turn-9" }));
	hook(fx, DIRECT, preAgent("plain prompt", { turn_id: "turn-10" }));
	const state = JSON.parse(readFileSync(join(fx.data, "state", "sess-main.json"), "utf8"));
	assert.equal(state.turnId, "turn-10");
	assert.equal(state.turn.directBypass, false, "the new turn is not bypassed");
});

test("a custom directPrefix from config is honoured", () => {
	const fx = fixture("custom-prefix", { config: { delegation: { mode: "enforce", directPrefix: "!now" } } });
	assert.equal(hook(fx, DIRECT, preAgent("!now quick fix")).json.hook_specific_output.prompt, "quick fix");
	assert.equal(hook(fx, DIRECT, preAgent("!direct not it")).stdout, "");
});

test("subagent payloads and non-pre_agent events are untouched; bad JSON fails open", () => {
	const fx = fixture("passthrough", { config: ENFORCE });
	assert.equal(hook(fx, DIRECT, preAgent("!direct hi", { parent_session_id: "child-1" })).stdout, "");
	assert.equal(hook(fx, DIRECT, { hook_event_name: "pre_tool", tool_name: "file_system.bash", tool_input: { command: "ls" } }).stdout, "");
});
