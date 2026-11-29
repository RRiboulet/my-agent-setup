// Tests for vibe-plugin/ai.mistral.vibe/scripts/orchestrator-context.mjs —
// the delegation-context pre_agent hook. In enforce mode it appends standing
// orchestrator instructions (additional_context) to each main-session prompt;
// it stays silent in warn/off mode, for subagent payloads, and on a !direct
// turn. Contract: JSON payload on stdin, silence or a structured response on
// stdout, always exit 0.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ENFORCE, OFF, WARN, fixture, hook, runHook, script } from "./helpers.mjs";

const CONTEXT = "orchestrator-context.mjs";
const preAgent = (extra = {}) => ({
	hook_event_name: "pre_agent",
	agent_name: "default",
	prompt: "go",
	...extra,
});

test("enforce mode injects standing orchestrator instructions into the prompt", () => {
	const fx = fixture("active", { config: ENFORCE });
	const out = hook(fx, CONTEXT, preAgent());
	const context = out.json?.hook_specific_output?.additional_context;
	assert.equal(typeof context, "string");
	for (const needle of ["parent gate", "my-agent-vibe:coder", "my-agent-vibe:explore", "my-agent-vibe:reviewer", "!direct", "steer"]) {
		assert.ok(context.includes(needle), `context mentions ${needle}`);
	}
});

test("warn and off modes stay silent, and so do subagent payloads", () => {
	for (const config of [WARN, OFF, {}]) {
		const fx = fixture(`mode-${JSON.stringify(config)}`, { config });
		// warn/off: silent; unconfigured defaults to enforce so only warn/off here
		if (config === WARN || config === OFF) assert.equal(hook(fx, CONTEXT, preAgent()).stdout, "");
	}
	const fx = fixture("child", { config: ENFORCE });
	assert.equal(hook(fx, CONTEXT, preAgent({ parent_session_id: "child-abc" })).stdout, "");
});

test("a !direct turn gets no injection (the bypass already lifted the guardrails)", () => {
	const fx = fixture("bypass", { config: ENFORCE });
	hook(fx, "delegation-direct.mjs", { ...preAgent(), prompt: "!direct fix it", turn_id: "turn-1" });
	assert.equal(hook(fx, CONTEXT, preAgent({ turn_id: "turn-1" })).stdout, "");
	const out = hook(fx, CONTEXT, preAgent({ turn_id: "turn-2" }));
	assert.ok(out.json?.hook_specific_output?.additional_context, "the next turn is injected again");
});

test("a payload that is not JSON fails open", () => {
	const fx = fixture("badjson", { config: ENFORCE });
	const result = runHook(script(CONTEXT), "{oops", { PLUGIN_DATA: fx.data, HOME: fx.home, __cwd: fx.cwd });
	assert.equal(result.status, 0);
	assert.equal(result.stdout, "");
});
