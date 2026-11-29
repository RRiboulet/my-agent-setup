// Tests for the shared config schema (scripts/lib/config.mjs): project
// .vibe/orchestrator.json overrides user ~/.vibe/orchestrator.json, keys mirror
// pi, and every default gives pi parity (enforce by default when unconfigured).
// Malformed files/values never throw — the default applies.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../ai.mistral.vibe/scripts/lib/config.mjs";
import { ENFORCE, fixture } from "./helpers.mjs";

test("unconfigured means enforce with pi-parity defaults", () => {
	const fx = fixture("defaults", { config: {} });
	const { config, sources } = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(config.mode, "enforce");
	assert.equal(config.directPrefix, "!direct");
	assert.equal(config.maxEditedFilesPerTurn, 2, "ticket 03 raised the R2 default file cap 1 -> 2 on both harnesses");
	assert.equal(config.maxEditLines, 20);
	assert.equal(config.steerUnlockThreshold, 2);
	assert.equal(config.softFirstOffense, true, "ticket 02 flipped the R1 default to soft-first on both harnesses");
	assert.equal(config.discoveryReclassifyRefill, false);
	assert.deepEqual(config.block, { waitForSubagents: false });
	assert.equal(config.verification, null);
	assert.equal(config.lockScope, "worktree");
	assert.equal(config.reserveOverride, false);
	assert.deepEqual(config.reservations, {});
	assert.deepEqual(config.loopBreaker, { repeatLimit: 3, window: 40, maxBlocksPerTurn: 1 });
	assert.deepEqual(sources.read, [fx.cwd + "/.vibe/orchestrator.json"]);
});

test("project config overrides the user config key by key", () => {
	const fx = fixture("layers", {
		config: { delegation: { mode: "warn", maxEditLines: 5 }, verification: { command: "npm test" } },
		userConfig: {
			delegation: { mode: "off", maxEditLines: 99, steerUnlockThreshold: 7 },
			workspace: { lockScope: "repo" },
			loopBreaker: { repeatLimit: 9 },
		},
	});
	const { config } = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(config.mode, "warn", "project wins");
	assert.equal(config.maxEditLines, 5, "project wins");
	assert.equal(config.steerUnlockThreshold, 7, "user fills the gaps");
	assert.equal(config.lockScope, "repo", "user fills the gaps");
	assert.equal(config.loopBreaker.repeatLimit, 9, "project layer without loopBreaker keeps the user value");
	assert.deepEqual(config.loopBreaker.window, 40);
	assert.equal(config.verification.command, "npm test");
	assert.equal(config.verification.timeoutMs, 300_000);
});

test("Vibe-only reservations and loopBreaker blocks parse and merge per key", () => {
	const fx = fixture("vibe-only", {
		config: { reservations: { "src/**": "main-session" }, loopBreaker: { window: 10 } },
		userConfig: { reservations: { "docs/**": "user-label", "src/**": "user-label" }, loopBreaker: { repeatLimit: 2 } },
	});
	const { config } = loadConfig(fx.cwd, { home: fx.home });
	assert.deepEqual(config.reservations, { "src/**": "main-session", "docs/**": "user-label" });
	assert.deepEqual(config.loopBreaker, { repeatLimit: 2, window: 10, maxBlocksPerTurn: 1 });
});

test("the roundtrip-reduction knobs layer per key: project delegation/block win, user fills the gaps", () => {
	const fx = fixture("knobs-layers", {
		config: {
			delegation: { softFirstOffense: false, maxEditedFilesPerTurn: 2 },
			block: { waitForSubagents: false },
		},
		userConfig: {
			delegation: { softFirstOffense: true, discoveryReclassifyRefill: true, maxEditedFilesPerTurn: 5 },
			block: { waitForSubagents: true },
		},
	});
	const { config, warnings } = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(config.softFirstOffense, false, "project wins");
	assert.equal(config.maxEditedFilesPerTurn, 2, "project wins");
	assert.equal(config.discoveryReclassifyRefill, true, "user fills the gaps");
	assert.equal(config.block.waitForSubagents, false, "project block wins");
	assert.deepEqual(warnings, []);
});

test("invalid roundtrip-reduction knob values warn and fall back to defaults, never throw", () => {
	const fx = fixture("knobs-invalid", {
		config: {
			delegation: { softFirstOffense: "yes", discoveryReclassifyRefill: 1, maxEditedFilesPerTurn: 0 },
			block: { waitForSubagents: "yes" },
		},
	});
	const { config, warnings } = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(config.softFirstOffense, true, "invalid value falls back to the (now soft) default");
	assert.equal(config.discoveryReclassifyRefill, false);
	assert.equal(config.maxEditedFilesPerTurn, 2, "invalid value falls back to the (ticket 03) default");
	assert.deepEqual(config.block, { waitForSubagents: false });
	assert.ok(warnings.some((w) => w.includes("delegation.softFirstOffense must be a boolean")), warnings.join(" | "));
	assert.ok(warnings.some((w) => w.includes("delegation.discoveryReclassifyRefill must be a boolean")), warnings.join(" | "));
	assert.ok(warnings.some((w) => w.includes("delegation.maxEditedFilesPerTurn must be a positive integer")), warnings.join(" | "));
	assert.ok(warnings.some((w) => w.includes("block.waitForSubagents must be a boolean")), warnings.join(" | "));

	const fx2 = fixture("block-not-object", { config: { block: "nope" } });
	const bad = loadConfig(fx2.cwd, { home: fx2.home });
	assert.deepEqual(bad.config.block, { waitForSubagents: false });
	assert.ok(bad.warnings.some((w) => w.includes("block must be an object")), bad.warnings.join(" | "));
});

test("invalid values fall back to defaults with warnings, never throw", () => {
	const fx = fixture("invalid", {
		config: {
			delegation: { mode: "sometimes", directPrefix: "  ", maxEditLines: -3, maxEditedFilesPerTurn: 1.5, steerUnlockThreshold: "two" },
			verification: { command: "" },
			workspace: { lockScope: "universe", reserveOverride: "yes" },
			reservations: { "src/**": 42, "ok/**": "holder" },
			loopBreaker: { repeatLimit: 0, window: -1, maxBlocksPerTurn: "x" },
		},
	});
	const { config, warnings } = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(config.mode, "enforce");
	assert.equal(config.directPrefix, "!direct");
	assert.equal(config.maxEditLines, 20);
	assert.equal(config.maxEditedFilesPerTurn, 2, "invalid 1.5 falls back to the (ticket 03) default");
	assert.equal(config.steerUnlockThreshold, 2);
	assert.equal(config.verification, null);
	assert.equal(config.lockScope, "worktree");
	assert.equal(config.reserveOverride, false);
	assert.deepEqual(config.reservations, { "ok/**": "holder" });
	assert.equal(config.loopBreaker.repeatLimit, 0, "an explicit 0 is honoured (disables the breaker)");
	assert.equal(config.loopBreaker.window, 40);
	assert.equal(config.loopBreaker.maxBlocksPerTurn, 1);
	assert.ok(warnings.length >= 8, `warnings recorded: ${warnings.join(" | ")}`);
});

test("a missing or malformed user file is ignored; a malformed project file falls back", () => {
	const fx = fixture("malformed", { config: {}, userConfig: { delegation: { mode: "warn" } } });
	const good = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(good.config.mode, "warn");

	writeFileSync(fx.cwd + "/.vibe/orchestrator.json", "{ not json");
	const bad = loadConfig(fx.cwd, { home: fx.home });
	assert.equal(bad.config.mode, "warn", "user layer still applies when the project file is malformed");
	assert.ok(bad.warnings.some((w) => w.includes("not valid JSON")));

	const fx2 = fixture("no-user", { config: ENFORCE });
	const none = loadConfig(fx2.cwd, { home: fx2.home });
	assert.equal(none.config.mode, "enforce");
	assert.deepEqual(none.sources.read, [fx2.cwd + "/.vibe/orchestrator.json"]);
});
