import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	classifyCommitOrPrCommand,
	classifyTurn,
	clearDirtyState,
	countChangedLines,
	createDelegationState,
	DEFAULT_DELEGATION_CONFIG,
	DELEGATION_CONFIG_BASENAME,
	DELEGATION_CONFIG_ENV,
	DELEGATION_ENV,
	DELEGATION_MODES,
	DELEGATION_SECTION,
	evaluateCompletionGate,
	evaluateDiscovery,
	evaluateParentWrite,
	evaluateSubagentCall,
	applySubagentPatches,
	explainReadOnlyBashBlock,
	explainWorkerReadOnlyBashBlock,
	extractEditInfo,
	formatDelegationSection,
	formatTurnDirective,
	isCommitOrPrCommand,
	isReadOnlyBashAllowed,
	isReviewFile,
	isReviewInspectionBashCommand,
	isSoftReadOnlyBashBlock,
	isVerifyCommand,
	MAIN_REVIEW_VERDICTS,
	readDelegationConfig,
	RECORD_REVIEW_TOOL,
	recordChildSettled,
	recordFileMutation,
	recordMainModelReview,
	recordPassedCommand,
	recordReviewInspection,
	recordSteer,
	resetTurnState,
	type TurnMode,
} from "../../orchestrator/delegation.ts";
import { DEFAULT_GATE_CONFIG, readGateConfig } from "../../orchestrator/config.ts";
import { ORCHESTRATION_EVENTS } from "../../orchestrator/events.ts";
import { GATE_OVERRIDE_TOOL } from "../../orchestrator/gate.ts";
import orchestratorExtension from "../../orchestrator/index.ts";
import { createFakeHost, type FakeHost } from "./fake-pi.ts";
import { withEnv } from "./helpers.ts";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const dir = await mkdtemp(path.join(tmpdir(), "orchestrator-delegation-test-"));
	try {
		return await withEnv(
			{
				PI_CODING_AGENT_DIR: path.join(dir, ".test-agent-dir"),
				[DELEGATION_CONFIG_ENV]: undefined,
				[DELEGATION_ENV]: undefined,
			},
			() => fn(dir),
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** Pin the pre-R1 hard-deny-on-first-offense behavior for tests whose subject
 *  is not the soft-first path (state persistence, steer lineage, path
 *  resolution, tool hiding): they keep exercising the deny branch as before. */
async function pinHardFirstOffense(cwd: string): Promise<void> {
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await writeFile(
		path.join(cwd, ".pi", "orchestrator.json"),
		JSON.stringify({ version: 1, delegation: { softFirstOffense: false } }),
	);
}

async function startOrchestrator(
	cwd: string,
	options: {
		role?: "parent" | "worker";
		trusted?: boolean;
		model?: { provider: string; id: string };
		modelRegistry?: Record<string, unknown>;
		exec?: (command: string, args: string[], opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
		branch?: Record<string, unknown>[];
	} = {},
): Promise<FakeHost> {
	const branch = options.branch ?? [];
	const host = createFakeHost({
		sessionId: "delegation-test",
		cwd,
		trusted: options.trusted ?? true,
		model: options.model ?? { provider: "dbx-claude", id: "model_service.models.1adp-opus-5-5" },
		modelRegistry: options.modelRegistry,
		exec: options.exec as never,
		branch,
	});
	const origAppend = host.pi.appendEntry.bind(host.pi);
	host.pi.appendEntry = (customType: string, data?: unknown) => {
		origAppend(customType, data);
		branch.push({ type: "custom", id: `e-${branch.length}`, customType, data });
	};
	orchestratorExtension(host.pi, { role: options.role ?? "parent" });
	await host.fire("session_start", {});
	return host;
}

async function runPrompt(host: FakeHost, prompt: string, sections: Record<string, string> = {}) {
	const event = {
		type: "before_agent_start",
		messageType: "user",
		prompt,
		systemPrompt: "base system prompt",
		systemPromptOptions: { sections },
	};
	const res = await host.fire("before_agent_start", event);
	await host.fire("turn_start", { turnIndex: 0 });
	return { event, res, sections };
}

/**
 * Model `ExtensionRunner.emitBoundary` composition across multiple
 * `agent_before_settle` handlers (`entries` compose, `continue` is last-defined).
 */
async function fireBoundary(
	host: FakeHost,
	baseEvent: Record<string, unknown> = { entries: [], continue: false, outcome: "completed" },
): Promise<{ entries: unknown[]; continue: boolean }> {
	const handlers = host.handlers.get("agent_before_settle") ?? [];
	let entries: unknown[] = Array.isArray(baseEvent.entries) ? [...baseEvent.entries] : [];
	let shouldContinue = Boolean(baseEvent.continue);
	for (const handler of handlers) {
		const res = (await handler({ ...baseEvent, entries, continue: shouldContinue }, host.ctx)) as
			| { entries?: unknown[]; continue?: boolean }
			| undefined;
		if (res?.entries !== undefined) entries = res.entries;
		if (res?.continue !== undefined) shouldContinue = res.continue;
	}
	return { entries, continue: shouldContinue };
}

// --- 1. Config loading & precedence ----------------------------------------

test("readDelegationConfig uses enforce default and merges global, trusted project, and env layers", async () => {
	await withTempDir(async (root) => {
		const agentDir = path.join(root, "agent");
		const projectDir = path.join(root, "project");
		await mkdir(agentDir, { recursive: true });
		await mkdir(path.join(projectDir, ".pi"), { recursive: true });

		assert.deepEqual(DELEGATION_MODES, ["enforce", "warn", "off"]);

		// Defaults only
		const baseline = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(baseline.config.mode, "enforce");
		assert.equal(baseline.config.roles.coder?.provider, "opencode-go", "coder routes to opencode-go by default");
		assert.equal(baseline.config.roles.coder?.model, "glm-5.3-flash");
		assert.equal(baseline.config.roles.explore?.provider, "opencode-go", "explore routes to opencode-go by default");
		assert.equal(baseline.config.roles.explore?.model, "deepseek-v4.1-flash");
		assert.equal(baseline.warnings.length, 0);
		assert.equal(baseline.config.roles.explore?.provider, "opencode-go");
		assert.equal(baseline.config.roles.explore?.model, "deepseek-v4.1-flash");
		assert.equal(baseline.config.roles.explore?.configuredByUser, false);
		assert.equal(baseline.config.roles.reviewer?.inheritModel, true);

		// Global config overrides mode + customizes coder role
		await writeFile(
			path.join(agentDir, DELEGATION_CONFIG_BASENAME),
			JSON.stringify({
				mode: "warn",
				maxEditLines: 30,
				roles: {
					coder: { provider: "dbx-claude", model: "model_service.models.1adp-sonnet-5-5", thinking: "medium" },
				},
			}),
		);
		const withGlobal = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(withGlobal.config.mode, "warn");
		assert.equal(withGlobal.config.maxEditLines, 30);
		assert.equal(withGlobal.config.roles.coder?.provider, "dbx-claude");
		assert.equal(withGlobal.config.roles.coder?.model, "model_service.models.1adp-sonnet-5-5");
		assert.equal(withGlobal.config.roles.coder?.configuredByUser, true);
		assert.equal(withGlobal.config.roles.coder?.inheritModel, false);
		// Unmodified built-in role remains configuredByUser: false
		assert.equal(withGlobal.config.roles.explore?.configuredByUser, false);

		// Project config ignored when untrusted
		await writeFile(
			path.join(projectDir, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: {
					mode: "off",
					maxEditLines: 99,
					roles: {
						explore: { inheritModel: true },
					},
				},
			}),
		);
		const untrusted = readDelegationConfig(projectDir, { trusted: false, agentDir, env: {} });
		assert.equal(untrusted.config.mode, "warn");
		assert.equal(untrusted.config.maxEditLines, 30);
		assert.equal(untrusted.config.roles.explore?.inheritModel, false);

		// Project config applied when trusted
		const trusted = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(trusted.config.mode, "off");
		assert.equal(trusted.config.maxEditLines, 99);
		assert.equal(trusted.config.roles.explore?.inheritModel, true);
		assert.equal(trusted.config.roles.explore?.configuredByUser, true);

		// Env override wins over project & global
		const envOverridden = readDelegationConfig(projectDir, {
			trusted: true,
			agentDir,
			env: { [DELEGATION_ENV]: "enforce" },
		});
		assert.equal(envOverridden.config.mode, "enforce");
	});
});

test("readDelegationConfig supports explicit config path env and survives malformed JSON", async () => {
	await withTempDir(async (root) => {
		const agentDir = path.join(root, "agent");
		const projectDir = path.join(root, "project");
		const customPath = path.join(root, "custom-delegation.json");
		await mkdir(agentDir, { recursive: true });
		await mkdir(path.join(projectDir, ".pi"), { recursive: true });

		await writeFile(customPath, "{ broken json");
		await writeFile(path.join(projectDir, ".pi", "orchestrator.json"), "{ also broken");

		const res = readDelegationConfig(projectDir, {
			trusted: true,
			agentDir,
			env: { [DELEGATION_CONFIG_ENV]: customPath },
		});
		assert.equal(res.config.mode, "enforce");
		assert.ok(res.warnings.length >= 2, "collects warnings for both malformed files");
	});
});

test("readDelegationConfig layers the roundtrip-reduction knobs (softFirstOffense, maxEditedFilesPerTurn, discoveryReclassifyRefill); `block` is NOT a delegation key — the gate config's top-level block is the single effective path (ticket 08 / F4)", async () => {
	await withTempDir(async (root) => {
		const agentDir = path.join(root, "agent");
		const projectDir = path.join(root, "project");
		await mkdir(agentDir, { recursive: true });
		await mkdir(path.join(projectDir, ".pi"), { recursive: true });

		// Defaults: ticket 02 flipped softFirstOffense to true (spec R1), ticket 03
		// raised maxEditedFilesPerTurn to 2 (spec R2), ticket 04 flipped
		// discoveryReclassifyRefill to true (spec R3); the default setup warns about
		// nothing and the delegation config no longer carries a `block` key (F4).
		const baseline = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(baseline.config.softFirstOffense, true);
		assert.equal(baseline.config.discoveryReclassifyRefill, true);
		assert.equal(baseline.config.maxEditedFilesPerTurn, 2);
		assert.equal("block" in baseline.config, false, "the delegation config has no block key (F4)");
		assert.deepEqual(baseline.warnings, []);
		// The gate config owns the effective block.waitForSubagents (spec R4,
		// default true); it reads the same project file's top-level block.
		assert.equal(readGateConfig(projectDir).config.block.waitForSubagents, true);
		assert.equal(DEFAULT_GATE_CONFIG.block.waitForSubagents, true);

		// Global layer: the whole file is the delegation layer, so the new keys
		// are flat. A `block` in a delegation layer is inert and now rejected with
		// a warning instead of silently accepted.
		await writeFile(
			path.join(agentDir, DELEGATION_CONFIG_BASENAME),
			JSON.stringify({
				softFirstOffense: true,
				discoveryReclassifyRefill: true,
				maxEditedFilesPerTurn: 3,
				block: { waitForSubagents: true },
			}),
		);
		const withGlobal = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(withGlobal.config.softFirstOffense, true);
		assert.equal(withGlobal.config.discoveryReclassifyRefill, true);
		assert.equal(withGlobal.config.maxEditedFilesPerTurn, 3);
		assert.equal("block" in withGlobal.config, false, "a block in the global delegation layer is not merged");
		assert.match(withGlobal.warnings.join(" "), /block is not a delegation key/);

		// Project layer: `delegation` section for the delegation keys; the project
		// file's top-level `block` belongs to the gate config, not to readDelegationConfig.
		await writeFile(
			path.join(projectDir, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: { softFirstOffense: false, maxEditedFilesPerTurn: 2, block: { waitForSubagents: false } },
				block: { waitForSubagents: false },
			}),
		);
		const untrusted = readDelegationConfig(projectDir, { trusted: false, agentDir, env: {} });
		assert.equal(untrusted.config.softFirstOffense, true, "untrusted project layer is ignored");
		assert.equal("block" in untrusted.config, false);

		const trusted = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(trusted.config.softFirstOffense, false, "project wins over global");
		assert.equal(trusted.config.maxEditedFilesPerTurn, 2, "project wins over global");
		assert.equal(trusted.config.discoveryReclassifyRefill, true, "global fills the gaps");
		assert.equal("block" in trusted.config, false, "top-level project block is not merged into the delegation config (F4)");
		assert.match(
			trusted.warnings.join(" "),
			/delegation\.block|block is not a delegation key/,
			"a block under the delegation section warns as inert",
		);
		// ...while the gate config picks the same file's top-level block up (project wins).
		assert.equal(
			readGateConfig(projectDir).config.block.waitForSubagents,
			false,
			"the project top-level block is the gate config's effective path",
		);

		// Env override still lands last (mode).
		const envOverridden = readDelegationConfig(projectDir, {
			trusted: true,
			agentDir,
			env: { [DELEGATION_ENV]: "off" },
		});
		assert.equal(envOverridden.config.mode, "off");
		assert.equal(envOverridden.config.softFirstOffense, false, "env layer does not touch the new keys");
	});
});

test("readDelegationConfig warns (never throws) on invalid roundtrip-reduction knob values; an inert delegation-side `block` is rejected with a warning (ticket 08 / F4)", async () => {
	await withTempDir(async (root) => {
		const agentDir = path.join(root, "agent");
		const projectDir = path.join(root, "project");
		await mkdir(agentDir, { recursive: true });
		await mkdir(path.join(projectDir, ".pi"), { recursive: true });

		await writeFile(
			path.join(projectDir, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: {
					softFirstOffense: "yes",
					discoveryReclassifyRefill: 1,
					maxEditedFilesPerTurn: 0,
					block: { waitForSubagents: "yes" },
				},
				block: { waitForSubagents: "yes" },
			}),
		);
		const res = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(res.config.softFirstOffense, true, "invalid value falls back to the (now soft) default");
		assert.equal(res.config.discoveryReclassifyRefill, true, "invalid value falls back to the (now refilling) default");
		assert.equal(res.config.maxEditedFilesPerTurn, 2, "invalid value falls back to the (ticket 03) default");
		assert.equal("block" in res.config, false, "no block key on the delegation config (F4)");
		const joined = res.warnings.join(" ");
		assert.match(joined, /softFirstOffense must be a boolean/);
		assert.match(joined, /discoveryReclassifyRefill must be a boolean/);
		assert.match(joined, /maxEditedFilesPerTurn must be a positive integer/);
		assert.match(joined, /block is not a delegation key/, "a block under delegation warns as inert, not as a value error");
		assert.doesNotMatch(joined, /block\.waitForSubagents must be a boolean/, "the top-level block is the gate's key, not read here");
		// The gate config reads the same top-level block and applies its own validation.
		const gate = readGateConfig(projectDir);
		assert.equal(gate.config.block.waitForSubagents, true, "invalid gate block value falls back to the R4 default true");
		assert.match(gate.warning ?? "", /block\.waitForSubagents must be a boolean/);

		// The same invalid values in the global layer warn the same way.
		await rm(path.join(projectDir, ".pi", "orchestrator.json"));
		await writeFile(
			path.join(agentDir, DELEGATION_CONFIG_BASENAME),
			JSON.stringify({ softFirstOffense: 1, block: { waitForSubagents: null } }),
		);
		const globalInvalid = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(globalInvalid.config.softFirstOffense, true, "invalid value falls back to the (now soft) default");
		assert.equal("block" in globalInvalid.config, false);
		assert.match(globalInvalid.warnings.join(" "), /softFirstOffense must be a boolean/);
		assert.match(globalInvalid.warnings.join(" "), /block is not a delegation key/);
	});
});

// --- 2. Turn classifier ----------------------------------------------------

test("classifyTurn classifies all 6 modes, strips !direct, and detects model mentions", () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;

	const sec = classifyTurn("Audit this auth flow for XSS and SQL injection vulnerabilities", cfg);
	assert.equal(sec.turnMode, "security");
	assert.equal(sec.discoveryBudget, 2);
	assert.equal(sec.directBypass, false);

	const rev = classifyTurn("Review the PR diff on this branch", cfg);
	assert.equal(rev.turnMode, "review");
	assert.equal(rev.discoveryBudget, 5);

	const dbg = classifyTurn("Debug why the checkout test fails with a stack trace", cfg);
	assert.equal(dbg.turnMode, "debug");
	assert.equal(dbg.discoveryBudget, 5);

	const qf = classifyTurn("Quick fix: fix typo in the header comment", cfg);
	assert.equal(qf.turnMode, "quick-fix");
	assert.equal(qf.discoveryBudget, 4);

	const qa = classifyTurn("Where is registerDelegationRuntime called and how does it work?", cfg);
	assert.equal(qa.turnMode, "qa");
	assert.equal(qa.discoveryBudget, 8);

	const impl = classifyTurn("Implement role-based routing in the orchestrator", cfg);
	assert.equal(impl.turnMode, "implement");
	assert.equal(impl.discoveryBudget, 4);

	// !direct prefix (case-insensitive, trimmed)
	const direct = classifyTurn("   !DIRECT  How does the gate handle retries using opus? ", cfg);
	assert.equal(direct.directBypass, true);
	assert.equal(direct.turnMode, "qa");
	assert.equal(direct.promptHasModelMention, true);

	// "!directly" must NOT trigger bypass
	const notDirect = classifyTurn("!directly implement feature", cfg);
	assert.equal(notDirect.directBypass, false);
});

// --- 3. Discovery budget enforcement ---------------------------------------

test("discovery budget enforces per-mode caps with a per-turn soft first offense (R1), respects warn/off/!direct, and resets on next prompt", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);

		// Security mode cap = 2: the first overflow warns and proceeds, the second blocks
		await runPrompt(host, "Check for security vulnerabilities in auth");
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "a.ts" } }), undefined);
		assert.equal(await host.fire("tool_call", { toolName: "grep", input: { pattern: "token" } }), undefined);
		const third = await host.fire("tool_call", { toolName: "find", input: { pattern: "*.ts" } });
		assert.equal(third, undefined, "first budget overflow in the turn is soft-allowed (R1)");
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /Discovery budget exceeded/.test(n.message) && /explore/i.test(n.message),
			),
			"the steering warning names the explore role",
		);
		const fourth = (await host.fire("tool_call", { toolName: "ls", input: { path: "." } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(fourth?.block, true, "second overflow in the same turn hard-denies");
		assert.match(fourth?.reason ?? "", /explore/i);

		// New prompt resets discovery counter AND the warn-once state (QA mode cap = 8)
		await runPrompt(host, "How does auth work in this codebase?");
		for (let i = 0; i < 8; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "ls", input: { path: "." } }), undefined);
		}
		const ninth = await host.fire("tool_call", { toolName: "read", input: { path: "b.ts" } });
		assert.equal(ninth, undefined, "the new turn warns again on its first overflow");
		const tenth = (await host.fire("tool_call", { toolName: "read", input: { path: "c.ts" } })) as
			| { block?: boolean }
			| undefined;
		assert.equal(tenth?.block, true);

		// !direct bypasses discovery cap
		await runPrompt(host, "!direct Check for security vulnerabilities");
		for (let i = 0; i < 5; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `f${i}.ts` } }), undefined);
		}

		// warn mode notifies instead of blocking (no warn-once outside enforce)
		await host.runCommand("delegation", "warn");
		await runPrompt(host, "Audit security");
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "1.ts" } }), undefined);
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "2.ts" } }), undefined);
		const warned = await host.fire("tool_call", { toolName: "read", input: { path: "3.ts" } });
		assert.equal(warned, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /Discovery budget/i.test(n.message)));
		const warnedAgain = await host.fire("tool_call", { toolName: "read", input: { path: "4.ts" } });
		assert.equal(warnedAgain, undefined, "warn mode never blocks");
		assert.ok(
			host.notifications.filter((n) => n.type === "warning" && /Discovery budget/i.test(n.message)).length >= 2,
			"warn mode notifies on every overflow, not once",
		);

		// off mode neither blocks nor warns
		host.notifications.length = 0;
		await host.runCommand("delegation", "off");
		await runPrompt(host, "Audit security");
		for (let i = 0; i < 4; i += 1) {
			assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: `o${i}.ts` } }), undefined);
		}
		assert.equal(host.notifications.length, 0);
	});
});

// --- 4. Parent write caps & steer-to-unlock --------------------------------

test("countChangedLines trims identical leading and trailing context lines", () => {
	const prefix = Array.from({ length: 15 }, (_, i) => `const pre${i} = ${i};`).join("\n");
	const suffix = Array.from({ length: 15 }, (_, i) => `const post${i} = ${i};`).join("\n");
	const oldText = `${prefix}\nconst x = 1;\nconst y = 2;\n${suffix}`;
	const newText = `${prefix}\nconst x = 10;\nconst y = 20;\n${suffix}`;
	assert.equal(countChangedLines(oldText, newText), 2);

	const info = extractEditInfo("edit", { path: "src/a.ts", edits: [{ oldText, newText }] });
	assert.equal(info.changedLines, 2);

	const legacyInfo = extractEditInfo("edit", { path: "src/a.ts", old_str: "a\nb", new_str: "a\nb\nc" });
	assert.equal(legacyInfo.changedLines, 1);
});

test("parent write caps: R1 soft first offense per rule per turn, then hard deny; 2 steers still unlock editing", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement a fix");

		// write: first violation warns + proceeds, second hard-denies with the same reason
		let writeRes = await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const x = 1;\n" },
		});
		assert.equal(writeRes, undefined, "first write is soft-allowed");
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /cannot invoke `write`/.test(n.message) && /coder/.test(n.message)),
		);
		host.notifications.length = 0;
		writeRes = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new2.ts", content: "export const y = 2;\n" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(writeRes?.block, true);
		assert.match(writeRes?.reason ?? "", /coder/);

		// unread edit: first warns + proceeds, second hard-denies
		let unreadRes = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: "a", newText: "b" },
		});
		assert.equal(unreadRes, undefined);
		assert.ok(host.notifications.some((n) => /unread/i.test(n.message)));
		host.notifications.length = 0;
		unreadRes = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/other.ts", oldText: "a", newText: "b" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(unreadRes?.block, true);
		assert.match(unreadRes?.reason ?? "", /unread/i);

		// Read src/a.ts and src/b.ts
		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "read", input: { path: "src/b.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/b.ts" }, isError: false, content: [] });

		// 2-line change inside a 30-line context block ALLOWED without a warning
		// (changed-line trimming counts 2, not 32; the turn's line total is still low)
		const ctxPre = Array.from({ length: 15 }, (_, i) => `ctx pre ${i}`).join("\n");
		const ctxPost = Array.from({ length: 15 }, (_, i) => `ctx post ${i}`).join("\n");
		const smallEdit = await host.fire("tool_call", {
			toolName: "edit",
			input: {
				path: "src/a.ts",
				edits: [{ oldText: `${ctxPre}\na\nb\n${ctxPost}`, newText: `${ctxPre}\na1\nb1\n${ctxPost}` }],
			},
		});
		assert.equal(smallEdit, undefined);
		assert.equal(host.notifications.length, 0, "within caps: no warning");

		// >20 changed lines in one edit: first warns + proceeds, second hard-denies
		const bigOld = Array.from({ length: 21 }, (_, i) => `old ${i}`).join("\n");
		const bigNew = Array.from({ length: 21 }, (_, i) => `new ${i}`).join("\n");
		const bigEdit = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: bigOld, newText: bigNew },
		});
		assert.equal(bigEdit, undefined, "first over-line edit is soft-allowed");
		assert.ok(host.notifications.some((n) => /21 lines \(cap: 20\)/.test(n.message)));
		host.notifications.length = 0;
		const bigEdit2 = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: bigOld, newText: bigNew },
		})) as { block?: boolean } | undefined;
		assert.equal(bigEdit2?.block, true);
		// F1 (ticket 08): the turn's line total is now over the cap and the
		// edit-lines warn-once is spent, so any further edit hard-denies (coder).
		const overflowEdit = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: "x", newText: "y" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(overflowEdit?.block, true, "further overflow of the per-turn line total hard-denies");
		assert.match(overflowEdit?.reason ?? "", /coder/);

		// Next prompt resets the per-turn counters (files AND line total); the
		// file-cap rule then gets its own warn-once in the fresh turn.
		await runPrompt(host, "Implement another fix");
		host.notifications.length = 0;
		// R2 (ticket 03): 2 files within the line budget stay in the parent, silently.
		const firstFile = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: "x", newText: "y" },
		});
		assert.equal(firstFile, undefined);
		const secondFile = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: "x", newText: "y" },
		});
		assert.equal(secondFile, undefined, "2nd file within the caps: silent");
		assert.equal(host.notifications.length, 0, "within both budgets: no warning");
		// The 3rd distinct file is the file-cap first offense: warns + proceeds (R1), a 4th hard-denies.
		await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/c.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "read", input: { path: "src/d.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/d.ts" }, isError: false, content: [] });
		const thirdFile = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/c.ts", oldText: "x", newText: "y" },
		});
		assert.equal(thirdFile, undefined, "file-cap first offense warns + proceeds");
		assert.ok(host.notifications.some((n) => /at most 2 file/.test(n.message)));
		host.notifications.length = 0;
		const fourthFile = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/d.ts", oldText: "x", newText: "y" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(fourthFile?.block, true);
		assert.match(fourthFile?.reason ?? "", /at most 2 file/);

		// 2 steers for same known run id unlock parent editing for rest of turn
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "run-42",
			status: "running",
			at: Date.now(),
		});
		await host.fire("tool_call", { toolName: "subagent_interrupt", input: { id: "run-42" } });
		await host.fire("tool_call", { toolName: "subagent_resume", input: { id: "run-42", task: "try again" } });
		assert.ok(host.notifications.some((n) => /unlocked/i.test(n.message)));

		const unlockedEdit = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: "x", newText: "y" },
		});
		assert.equal(unlockedEdit, undefined);
		const unlockedWrite = await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const x = 1;\n" },
		});
		assert.equal(unlockedWrite, undefined);
	});
});

// --- 4b. R1: soft first offense per rule per turn (ticket drr/02) ------------

const R1_BIG_OLD = Array.from({ length: 21 }, (_, i) => `old ${i}`).join("\n");
const R1_BIG_NEW = Array.from({ length: 21 }, (_, i) => `new ${i}`).join("\n");

test("R1 pure: evaluateParentWrite allows the first same-rule violation once with a warning, then denies with the same reason; rules are independent; state resets per turn", () => {
	const config = { ...DEFAULT_DELEGATION_CONFIG, softFirstOffense: true };
	assert.equal(DEFAULT_DELEGATION_CONFIG.mode, "enforce");
	assert.equal(DEFAULT_DELEGATION_CONFIG.softFirstOffense, true, "ticket 02 flips the default to soft-first");

	// write rule: warn once, then deny
	let state = createDelegationState();
	let r = evaluateParentWrite(state, config, "write", { path: "/repo/w.ts", content: "x\n" });
	assert.equal(r.allowed, true);
	assert.match(r.warning ?? "", /cannot invoke `write` directly/);
	assert.match(r.warning ?? "", /coder/);
	assert.equal(r.reason, undefined);
	r = evaluateParentWrite(state, config, "write", { path: "/repo/w2.ts", content: "x\n" });
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /cannot invoke `write` directly/);
	assert.equal(r.warning, undefined);

	// unread-file rule: warn once, then deny
	state = createDelegationState();
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: "a", newText: "b" }, "/repo");
	assert.equal(r.allowed, true);
	assert.match(r.warning ?? "", /unread file/);
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/b.ts", oldText: "a", newText: "b" }, "/repo");
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /unread file/);

	// edit-line cap: warn once, then deny
	state = createDelegationState();
	state.viewedFiles.add("/repo/a.ts");
	state.viewedFiles.add("/repo/b.ts");
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(r.allowed, true);
	assert.match(r.warning ?? "", /21 lines \(cap: 20\)/);
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/b.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /21 lines \(cap: 20\)/);

	// edit-file cap (ticket 03 default maxEditedFilesPerTurn = 2): 2 files allowed
	// silently, the 3rd warns once (R1), the 4th denies
	state = createDelegationState();
	state.viewedFiles.add("/repo/a.ts");
	state.viewedFiles.add("/repo/b.ts");
	state.viewedFiles.add("/repo/c.ts");
	state.viewedFiles.add("/repo/d.ts");
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: "a", newText: "b" }, "/repo");
	assert.equal(r.allowed, true);
	assert.equal(r.warning, undefined, "within caps: no warning");
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/b.ts", oldText: "x", newText: "y" }, "/repo");
	assert.equal(r.allowed, true);
	assert.equal(r.warning, undefined, "2nd file within the default cap of 2: still no warning");
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/c.ts", oldText: "x", newText: "y" }, "/repo");
	assert.equal(r.allowed, true);
	assert.match(r.warning ?? "", /at most 2 file/);
	r = evaluateParentWrite(state, config, "edit", { path: "/repo/d.ts", oldText: "x", newText: "y" }, "/repo");
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /at most 2 file/);

	// per-rule independence in ONE turn: one warned write AND one warned unread
	// edit AND one warned over-file-cap edit AND one warned over-line edit.
	// (The file-cap offense is taken while the per-turn line total is still low:
	// F1/ticket 08 makes maxEditLines a per-turn TOTAL, so once the line budget
	// is blown every further edit hard-denies under the edit-lines rule.)
	state = createDelegationState();
	state.viewedFiles.add("/repo/a.ts");
	state.viewedFiles.add("/repo/b.ts");
	state.viewedFiles.add("/repo/c.ts");
	assert.equal(evaluateParentWrite(state, config, "write", { path: "/repo/w.ts", content: "x\n" }).allowed, true);
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/unread.ts", oldText: "a", newText: "b" }, "/repo").allowed,
		true,
	);
	// a.ts is the 3rd distinct file (w.ts and unread.ts reserved their paths): file-cap first offense warns
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: "x", newText: "y" }, "/repo").allowed,
		true,
	);
	// b.ts with a 21-line edit: single-edit line-cap first offense warns
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/b.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo")
			.allowed,
		true,
	);
	// every rule has now warned once in this turn: the same rules deny
	assert.equal(evaluateParentWrite(state, config, "write", { path: "/repo/w2.ts", content: "x\n" }).allowed, false);
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/unread2.ts", oldText: "a", newText: "b" }, "/repo").allowed,
		false,
	);
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/c.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo")
			.allowed,
		false,
	);
	// c.ts small edit also denies: the per-turn line total (24) is already over the
	// cap and the edit-lines warn-once is spent (file-cap would deny it too)
	assert.equal(
		evaluateParentWrite(state, config, "edit", { path: "/repo/c.ts", oldText: "x", newText: "y" }, "/repo").allowed,
		false,
	);

	// warn-once state is per turn: a new prompt resets it
	resetTurnState(state, classifyTurn("Implement something else", config));
	r = evaluateParentWrite(state, config, "write", { path: "/repo/w3.ts", content: "x\n" });
	assert.equal(r.allowed, true);
	assert.match(r.warning ?? "", /cannot invoke `write` directly/);

	// softFirstOffense: false keeps the hard deny on the first offense
	const hardConfig = { ...DEFAULT_DELEGATION_CONFIG, softFirstOffense: false };
	state = createDelegationState();
	r = evaluateParentWrite(state, hardConfig, "write", { path: "/repo/w.ts", content: "x\n" });
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /cannot invoke `write` directly/);
	assert.equal(r.warning, undefined);

	// warn mode is unchanged: violation still returns allowed=false + reason (the
	// runtime notifies); soft-first never engages outside enforce
	const warnConfig = { ...DEFAULT_DELEGATION_CONFIG, mode: "warn" as const, softFirstOffense: true };
	state = createDelegationState();
	r = evaluateParentWrite(state, warnConfig, "write", { path: "/repo/w.ts", content: "x\n" });
	assert.equal(r.allowed, false);
	assert.match(r.reason ?? "", /cannot invoke `write` directly/);
	assert.equal(r.warning, undefined);
});

test("R2 pure (ticket drr/03): the edit cap is a combined budget — default 2 files within maxEditLines; the 3rd file or the line overflow routes to coder; configured caps other than 2 are honored; unread-file rule unchanged", () => {
	const edit = (state: ReturnType<typeof createDelegationState>, cfg: typeof DEFAULT_DELEGATION_CONFIG, p: string) =>
		evaluateParentWrite(state, cfg, "edit", { path: p, oldText: "x", newText: "y" }, "/repo");
	const viewed = (...paths: string[]) => {
		const s = createDelegationState();
		for (const p of paths) s.viewedFiles.add(p);
		return s;
	};

	// The new default: up to 2 files per turn AND up to 20 changed lines per edit.
	assert.equal(DEFAULT_DELEGATION_CONFIG.maxEditedFilesPerTurn, 2, "ticket 03 raises the default file cap 1 -> 2");
	assert.equal(DEFAULT_DELEGATION_CONFIG.maxEditLines, 20);

	// 2 files in one turn (well within 20 changed lines) stay in the parent, silently.
	let state = viewed("/repo/a.ts", "/repo/b.ts", "/repo/c.ts", "/repo/d.ts");
	assert.equal(edit(state, DEFAULT_DELEGATION_CONFIG, "/repo/a.ts").allowed, true);
	const second = edit(state, DEFAULT_DELEGATION_CONFIG, "/repo/b.ts");
	assert.equal(second.allowed, true, "a two-file small fix stays in the parent");
	assert.equal(second.warning, undefined, "within both budgets: no warning");
	// 3rd file: R1 warn-once + steer to coder, then a 4th hard-denies
	const third = edit(state, DEFAULT_DELEGATION_CONFIG, "/repo/c.ts");
	assert.equal(third.allowed, true, "R1: the over-cap 3rd file warns once and proceeds");
	assert.match(third.warning ?? "", /at most 2 file\(s\) per turn/);
	assert.match(third.warning ?? "", /coder/);
	const fourth = edit(state, DEFAULT_DELEGATION_CONFIG, "/repo/d.ts");
	assert.equal(fourth.allowed, false);
	assert.match(fourth.reason ?? "", /at most 2 file\(s\) per turn/);
	assert.match(fourth.reason ?? "", /coder/);

	// Line overflow of a single edit still routes to coder, independent of the file count.
	state = viewed("/repo/a.ts", "/repo/b.ts");
	const big1 = evaluateParentWrite(state, DEFAULT_DELEGATION_CONFIG, "edit", { path: "/repo/a.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(big1.allowed, true);
	assert.match(big1.warning ?? "", /21 lines \(cap: 20\)/);
	const big2 = evaluateParentWrite(state, DEFAULT_DELEGATION_CONFIG, "edit", { path: "/repo/b.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(big2.allowed, false);
	assert.match(big2.reason ?? "", /21 lines \(cap: 20\)/);
	assert.match(big2.reason ?? "", /coder/);

	// Configured maxEditedFilesPerTurn: 3 is honored (3 files ok, the 4th warns).
	const cfg3 = { ...DEFAULT_DELEGATION_CONFIG, maxEditedFilesPerTurn: 3 };
	state = viewed("/repo/a.ts", "/repo/b.ts", "/repo/c.ts", "/repo/d.ts");
	for (const p of ["/repo/a.ts", "/repo/b.ts", "/repo/c.ts"]) assert.equal(edit(state, cfg3, p).allowed, true);
	const over3 = edit(state, cfg3, "/repo/d.ts");
	assert.equal(over3.allowed, true, "R1 warn-once on the 4th file");
	assert.match(over3.warning ?? "", /at most 3 file\(s\) per turn/);

	// Configured maxEditedFilesPerTurn: 1 is honored (the 2nd file warns).
	const cfg1 = { ...DEFAULT_DELEGATION_CONFIG, maxEditedFilesPerTurn: 1 };
	state = viewed("/repo/a.ts", "/repo/b.ts");
	assert.equal(edit(state, cfg1, "/repo/a.ts").allowed, true);
	const over1 = edit(state, cfg1, "/repo/b.ts");
	assert.equal(over1.allowed, true, "R1 warn-once on the 2nd file");
	assert.match(over1.warning ?? "", /at most 1 file\(s\) per turn/);

	// Unread-file rule unchanged: an edit still requires a session read (warn-once, then deny).
	state = createDelegationState();
	const unread1 = evaluateParentWrite(state, DEFAULT_DELEGATION_CONFIG, "edit", { path: "/repo/nope.ts", oldText: "a", newText: "b" }, "/repo");
	assert.equal(unread1.allowed, true);
	assert.match(unread1.warning ?? "", /unread file/);
	assert.equal(
		evaluateParentWrite(state, DEFAULT_DELEGATION_CONFIG, "edit", { path: "/repo/nope2.ts", oldText: "a", newText: "b" }, "/repo").allowed,
		false,
	);
});

// --- Ticket 08 / F1: maxEditLines is a per-turn TOTAL across the edited files -

const F1_LINES_15_OLD = Array.from({ length: 15 }, (_, i) => `old ${i}`).join("\n");
const F1_LINES_15_NEW = Array.from({ length: 15 }, (_, i) => `new ${i}`).join("\n");

test("F1 pure (ticket 08): maxEditLines is a per-turn total across the edited files — two 15-line edits: the 2nd is the R1 line-cap warn-once, further overflow hard-denies to coder; resets per turn; the single-edit cap still applies", () => {
	const config = DEFAULT_DELEGATION_CONFIG;
	const viewed = (...paths: string[]) => {
		const s = createDelegationState();
		for (const p of paths) s.viewedFiles.add(p);
		return s;
	};
	const edit15 = (state: ReturnType<typeof createDelegationState>, p: string) =>
		evaluateParentWrite(state, config, "edit", { path: p, oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW }, "/repo");

	// Two 15-line edits on two read files in one turn: 15 + 15 = 30 > 20 total.
	let state = viewed("/repo/a.ts", "/repo/b.ts", "/repo/c.ts");
	const first = edit15(state, "/repo/a.ts");
	assert.equal(first.allowed, true);
	assert.equal(first.warning, undefined, "the first 15-line edit is within the 20-line per-turn total");
	const second = edit15(state, "/repo/b.ts");
	assert.equal(second.allowed, true, "R1: the cumulative line-cap first offense warns once and proceeds");
	assert.match(second.warning ?? "", /30/);
	assert.match(second.warning ?? "", /cap: 20/);
	assert.match(second.warning ?? "", /total/);
	assert.match(second.warning ?? "", /coder/);
	assert.equal(second.reason, undefined);
	// Further overflow hard-denies with the coder routing reason — even a 1-line
	// edit on a third file, and even a re-edit of an already-touched file.
	const third = evaluateParentWrite(state, config, "edit", { path: "/repo/c.ts", oldText: "x", newText: "y" }, "/repo");
	assert.equal(third.allowed, false);
	assert.match(third.reason ?? "", /31/);
	assert.match(third.reason ?? "", /coder/);
	assert.equal(third.warning, undefined);
	const reedit = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: "x", newText: "y" }, "/repo");
	assert.equal(reedit.allowed, false, "the turn total is already over the cap: any further edit hard-denies");
	assert.match(reedit.reason ?? "", /coder/);

	// The accumulator resets per user prompt.
	resetTurnState(state, classifyTurn("Implement another fix", config));
	const fresh = edit15(state, "/repo/c.ts");
	assert.equal(fresh.allowed, true);
	assert.equal(fresh.warning, undefined, "a fresh turn starts with a clean 20-line total");

	// maxEditLines still bounds each single edit (21 lines in one edit).
	state = viewed("/repo/a.ts");
	const big1 = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(big1.allowed, true);
	assert.match(big1.warning ?? "", /21 lines \(cap: 20\)/);
	const big2 = evaluateParentWrite(state, config, "edit", { path: "/repo/a.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW }, "/repo");
	assert.equal(big2.allowed, false);
	assert.match(big2.reason ?? "", /21 lines \(cap: 20\)/);
	assert.match(big2.reason ?? "", /coder/);

	// softFirstOffense: false hard-denies the first cumulative overflow.
	const hardConfig = { ...DEFAULT_DELEGATION_CONFIG, softFirstOffense: false };
	state = viewed("/repo/a.ts", "/repo/b.ts");
	assert.equal(
		evaluateParentWrite(state, hardConfig, "edit", { path: "/repo/a.ts", oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW }, "/repo").allowed,
		true,
	);
	const hardOver = evaluateParentWrite(state, hardConfig, "edit", { path: "/repo/b.ts", oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW }, "/repo");
	assert.equal(hardOver.allowed, false, "soft off: the cumulative overflow denies on the first offense");
	assert.match(hardOver.reason ?? "", /30/);
	assert.match(hardOver.reason ?? "", /coder/);
	assert.equal(hardOver.warning, undefined);
});

test("R1 pure: evaluateDiscovery allows the first budget overflow once with a warning, then denies; resets per turn; soft off denies immediately", () => {
	const config = { ...DEFAULT_DELEGATION_CONFIG, softFirstOffense: true };
	let state = createDelegationState();
	state.turnMode = "security";
	state.discoveryBudget = 2;
	assert.equal(evaluateDiscovery(state, config, "read").allowed, true);
	assert.equal(evaluateDiscovery(state, config, "grep").allowed, true);
	const over = evaluateDiscovery(state, config, "find");
	assert.equal(over.allowed, true, "first overflow is soft-allowed");
	assert.match(over.warning ?? "", /Discovery budget exceeded/);
	assert.match(over.warning ?? "", /explore/);
	assert.equal(over.reason, undefined);
	const overAgain = evaluateDiscovery(state, config, "ls");
	assert.equal(overAgain.allowed, false);
	assert.match(overAgain.reason ?? "", /Discovery budget exceeded/);
	assert.equal(overAgain.warning, undefined);
	// non-discovery tools are untouched
	assert.equal(evaluateDiscovery(state, config, "bash").allowed, true);

	// per-turn reset
	resetTurnState(state, classifyTurn("How does auth work?", config));
	assert.equal(state.discoveryBudget, 8);
	for (let i = 0; i < 8; i += 1) assert.equal(evaluateDiscovery(state, config, "read").allowed, true);
	assert.equal(evaluateDiscovery(state, config, "read").allowed, true, "first overflow warns again in the new turn");
	assert.equal(evaluateDiscovery(state, config, "read").allowed, false);

	// softFirstOffense: false denies the first overflow
	const hardConfig = { ...DEFAULT_DELEGATION_CONFIG, softFirstOffense: false };
	state = createDelegationState();
	state.turnMode = "security";
	state.discoveryBudget = 2;
	evaluateDiscovery(state, hardConfig, "read");
	evaluateDiscovery(state, hardConfig, "read");
	const first = evaluateDiscovery(state, hardConfig, "read");
	assert.equal(first.allowed, false);
	assert.match(first.reason ?? "", /Discovery budget exceeded/);
	assert.equal(first.warning, undefined);
});

test("R1 runtime: first same-rule parent violation in a turn notifies a steering warning and proceeds; the second blocks with the verbatim reason; per-rule independence holds", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement a fix");

		// write: first proceeds with a warning naming coder, second blocks
		let res = await host.fire("tool_call", { toolName: "write", input: { path: "src/new.ts", content: "x\n" } });
		assert.equal(res, undefined, "first write is allowed");
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /cannot invoke `write` directly/.test(n.message) && /coder/.test(n.message),
			),
			"steering warning names the role to delegate to",
		);
		host.notifications.length = 0;
		res = (await host.fire("tool_call", { toolName: "write", input: { path: "src/new2.ts", content: "x\n" } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(res?.block, true);
		assert.match(res?.reason ?? "", /cannot invoke `write` directly/);
		assert.equal(host.notifications.length, 0, "the hard deny itself does not notify");

		// unread edit: first warns + proceeds, second blocks (different rule, own warn-once)
		res = await host.fire("tool_call", { toolName: "edit", input: { path: "src/unread.ts", oldText: "a", newText: "b" } });
		assert.equal(res, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /unread file/.test(n.message)));
		host.notifications.length = 0;
		res = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/unread2.ts", oldText: "a", newText: "b" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(res?.block, true);
		assert.match(res?.reason ?? "", /unread file/);

		// discovery overflow (implement budget 4): 5th discovery call warns + proceeds, 6th blocks
		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "read", input: { path: "src/b.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/b.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "grep", input: { pattern: "x" } });
		await host.fire("tool_call", { toolName: "find", input: { pattern: "*.ts" } });
		host.notifications.length = 0;
		res = await host.fire("tool_call", { toolName: "ls", input: { path: "." } });
		assert.equal(res, undefined, "first discovery overflow proceeds");
		assert.ok(
			host.notifications.some((n) => n.type === "warning" && /Discovery budget exceeded/.test(n.message) && /explore/.test(n.message)),
		);
		res = (await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(res?.block, true);
		assert.match(res?.reason ?? "", /Discovery budget exceeded/);

		// over-line-cap edit gets its warn-once in this turn; the second denies
		host.notifications.length = 0;
		res = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW },
		});
		assert.equal(res, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /21 lines \(cap: 20\)/.test(n.message)));
		res = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: R1_BIG_OLD, newText: R1_BIG_NEW },
		})) as { block?: boolean } | undefined;
		assert.equal(res?.block, true, "second over-line edit denies");
		// F1 (ticket 08): the turn's line total is now over the cap and the
		// edit-lines warn-once is spent, so a further small edit hard-denies too
		res = (await host.fire("tool_call", { toolName: "edit", input: { path: "src/b.ts", oldText: "x", newText: "y" } })) as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(res?.block, true, "further overflow of the per-turn line total hard-denies");
		assert.match(res?.reason ?? "", /coder/);

		// next user prompt resets the warn-once state AND the per-turn line total;
		// in the fresh turn the file-cap rule gets its own warn-once
		await runPrompt(host, "Implement another fix");
		host.notifications.length = 0;
		res = await host.fire("tool_call", { toolName: "edit", input: { path: "src/a.ts", oldText: "x", newText: "y" } });
		assert.equal(res, undefined, "fresh turn: 1st file within both budgets, silent");
		res = await host.fire("tool_call", { toolName: "edit", input: { path: "src/b.ts", oldText: "x", newText: "y" } });
		assert.equal(res, undefined, "fresh turn: 2nd file within both budgets, silent");
		assert.equal(host.notifications.length, 0);
		await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/c.ts" }, isError: false, content: [] });
		res = await host.fire("tool_call", { toolName: "edit", input: { path: "src/c.ts", oldText: "x", newText: "y" } });
		assert.equal(res, undefined, "file-cap first offense warns + proceeds");
		assert.ok(host.notifications.some((n) => n.type === "warning" && /at most 2 file/.test(n.message)));
		host.notifications.length = 0;
		res = (await host.fire("tool_call", { toolName: "edit", input: { path: "src/a.ts", oldText: "x", newText: "y" } })) as
			| { block?: boolean }
			| undefined;
		// src/a.ts already in editedFilesThisTurn and the line total is low -> within caps, allowed
		assert.equal(res, undefined);

		// the warn-once state resets again on the next prompt: first write warns again
		await runPrompt(host, "Implement yet another fix");
		host.notifications.length = 0;
		res = await host.fire("tool_call", { toolName: "write", input: { path: "src/new3.ts", content: "x\n" } });
		assert.equal(res, undefined);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /cannot invoke `write`/.test(n.message)));
		res = (await host.fire("tool_call", { toolName: "write", input: { path: "src/new4.ts", content: "x\n" } })) as
			| { block?: boolean }
			| undefined;
		assert.equal(res?.block, true);
	});
});

test("F1 runtime (ticket 08): the per-turn total line budget — the 2nd 15-line edit warns + proceeds, further overflow blocks with the coder reason, and the next prompt resets the accumulator", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement a fix");

		// Read the files first so the unread-file rule does not fire (discovery budget 4 covers 3 reads).
		for (const f of ["src/a.ts", "src/b.ts", "src/c.ts"]) {
			await host.fire("tool_call", { toolName: "read", input: { path: f } });
			await host.fire("tool_result", { toolName: "read", input: { path: f }, isError: false, content: [] });
		}

		let res = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW },
		});
		assert.equal(res, undefined, "the first 15-line edit is allowed silently");
		host.notifications.length = 0;

		res = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW },
		});
		assert.equal(res, undefined, "R1: the cumulative overflow (30 > 20) warns and proceeds");
		assert.ok(
			host.notifications.some(
				(n) => n.type === "warning" && /30/.test(n.message) && /cap: 20/.test(n.message) && /coder/.test(n.message),
			),
			"the steering warning names the turn total and the coder role",
		);
		host.notifications.length = 0;

		res = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/c.ts", oldText: "x", newText: "y" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(res?.block, true, "further overflow hard-denies");
		assert.match(res?.reason ?? "", /coder/);
		assert.equal(host.notifications.length, 0, "the hard deny itself does not notify");

		// The next user prompt resets the accumulator.
		await runPrompt(host, "Implement another fix");
		res = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/c.ts", oldText: F1_LINES_15_OLD, newText: F1_LINES_15_NEW },
		});
		assert.equal(res, undefined, "a fresh turn starts with a clean 20-line total");
	});
});

test("R1 runtime: softFirstOffense: false in project config restores the hard deny on the first offense", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, delegation: { softFirstOffense: false } }),
		);
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement a fix");
		const res = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "x\n" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(res?.block, true, "hard deny on the first offense");
		assert.match(res?.reason ?? "", /cannot invoke `write` directly/);
		assert.equal(host.notifications.length, 0);
	});
});

test("R1 runtime: warn mode with softFirstOffense on still notifies on every offense and never blocks", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await host.runCommand("delegation", "warn");
		await runPrompt(host, "Audit auth for security vulnerabilities");
		for (let i = 0; i < 4; i += 1) {
			const res = await host.fire("tool_call", { toolName: "read", input: { path: `w${i}.ts` } });
			assert.equal(res, undefined, "warn mode never blocks");
		}
		const warnings = host.notifications.filter((n) => n.type === "warning" && /Discovery budget/i.test(n.message));
		assert.equal(warnings.length, 2, "every overflow past the security budget of 2 notifies (no warn-once in warn mode)");
	});
});

// --- 5. Read-only bash allowlist -------------------------------------------

test("isReadOnlyBashAllowed enforces strict shell allowlist", () => {
	const allowed = [
		"ls",
		"ls -la src",
		"wc -l src/index.ts",
		"stat foo",
		"stat -c '%a %n' src/index.ts",
		"stat foo | head -n 5",
		"git status",
		"git status --porcelain",
		"git diff --stat",
		"git log --oneline -n 10 | head -n 5",
		"git log --oneline | head -n 20",
		"git --no-pager -C /tmp/repo show HEAD | tail -n 5",
		"git log --grep='a && b' -n 5 | wc -l",
		"git branch --show-current",
		"git branch -a",
		"git branch -vv",
		"git branch --list 'feat/*'",
		"git branch --color",
		"git branch --color=always",
		"git branch --abbrev=8 -v",
	];
	for (const cmd of allowed) {
		assert.equal(isReadOnlyBashAllowed(cmd), true, `expected allowed: ${cmd}`);
	}

	const denied = [
		"",
		"npm test",
		"pytest",
		"node --test",
		"git diff --output=/tmp/x",
		"git log --output /tmp/x",
		"git show --ext-diff HEAD",
		"git -c core.pager=sh log",
		"git branch --unset-up",
		"git branch --set-up=origin/foo",
		"git branch --edit-desc",
		"git branch -uorigin/bar",
		"git branch -D foo",
		"git branch -d foo",
		"git branch -m old new",
		"git branch new-branch",
		"git branch --color new-branch",
		"git branch --abbrev new-branch",
		"git branch --column new-branch",
		"ls @(npm test)",
		"git status && rm -rf /",
		"git status; echo hi",
		"git status || true",
		"git diff > out.txt",
		"cat < /etc/passwd",
		"echo $(whoami)",
		'git log "$(whoami)"',
		"git log `whoami`",
		"ls <(echo hi)",
		"ls\nrm -rf /",
		"stat foo && rm -rf /",
		"stat foo > out.txt",
		"stat foo | grep size",
		"git log | xargs rm",
		"git checkout -b foo",
	];
	for (const cmd of denied) {
		assert.equal(isReadOnlyBashAllowed(cmd), false, `expected denied: ${cmd}`);
	}
});

test("RB-6: isReadOnlyBashAllowed permits documented read-only gh inspection and safe git preflight while blocking mutations", () => {
	const allowed = [
		"gh auth status",
		"gh pr view 55",
		"gh pr view 55 --json title,state,headRefName",
		"gh pr list --state merged --search \"merged:>=2026-01-01\"",
		"gh pr checks 55 --repo owner/repo",
		"gh pr diff 55 | head -n 40",
		"gh pr status",
		"gh run list --repo owner/repo --limit 10",
		"gh run view 12345 --repo owner/repo --log-failed",
		"gh issue list --repo owner/repo --json number,title",
		"gh issue view 42",
		"gh release list --limit 5",
		"gh release view v1.0.0",
		"gh repo view",
		"gh repo view owner/repo",
		"gh repo view owner/repo --json name,defaultBranchRef",
		"gh repo view 55 --json name",
		"gh repo view owner/repo --jq .name",
		"gh repo view --hostname enterprise owner/repo",
		"git merge-base --is-ancestor dev HEAD",
		"git merge-base dev HEAD",
		"git describe --tags --abbrev=0",
		"git describe --always --dirty",
		"git fetch",
		"git fetch origin",
		"git fetch origin dev",
		"git fetch --tags",
		"git fetch --all",
		"git fetch --dry-run origin",
		"git --no-pager -C /repo fetch origin",
	];
	for (const cmd of allowed) {
		assert.equal(isReadOnlyBashAllowed(cmd), true, `expected allowed: ${cmd}`);
	}

	const denied = [
		"gh",
		"gh pr",
		"gh auth login",
		"gh auth logout",
		"gh auth token",
		"gh auth status --show-token",
		"gh auth status -t",
		"gh pr create --fill",
		"gh pr merge 55 --squash --delete-branch",
		"gh pr edit 55 --title new",
		"gh pr comment 55 --body hi",
		"gh pr close 55",
		"gh pr checkout 55",
		"gh pr review 55 --approve",
		"gh issue create --title bug",
		"gh issue edit 42 --title x",
		"gh issue close 42",
		"gh release create v1.0.0",
		"gh release delete v1.0.0",
		"gh release download v1.0.0",
		"gh repo create owner/repo",
		"gh repo delete owner/repo --yes",
		"gh repo edit owner/repo --description x",
		"gh repo sync owner/repo",
		"gh repo view owner/repo --web",
		"gh repo view -w owner/repo",
		"gh repo view owner/repo extra/positional",
		"gh repo view owner/repo && rm -rf /",
		"gh repo view owner/repo > repo.json",
		"gh repo view $(whoami)",
		"gh run rerun 123",
		"gh run cancel 123",
		"gh run watch 123",
		"gh api repos/owner/repo/pulls/55",
		"gh pr view 55 && rm -rf /",
		"gh pr list; echo pwned",
		"gh pr view 55 > pr.txt",
		"gh pr view $(whoami)",
		"gh pr view 55 | xargs rm",
		"git fetch origin dev:dev",
		"git fetch origin +refs/heads/main:refs/heads/main",
		"git fetch origin :branch",
		"git fetch -- origin dev:dev",
		"git fetch --force origin",
		"git fetch -f origin",
		"git fetch --prune",
		"git fetch -p",
		"git fetch --prune-tags",
		"git fetch -P",
		"git fetch -fp origin",
		"git fetch -u origin dev",
		"git fetch --update-head-ok origin dev",
		"git fetch --upload-pack=evil origin",
		"git -c core.sshCommand=evil fetch origin",
		"git checkout dev",
		"git switch dev",
		"git pull --ff-only",
		"git merge --ff-only main",
		"git tag -a v1.0.0 -m v1.0.0",
	];
	for (const cmd of denied) {
		assert.equal(isReadOnlyBashAllowed(cmd), false, `expected denied: ${cmd}`);
	}
});

test("RB-7: classifyCommitOrPrCommand and delegation-runtime gate gh pr merge through evaluateCompletionGate", async () => {
	assert.equal(classifyCommitOrPrCommand("gh pr merge 123 --squash --delete-branch"), "pr-merge");
	assert.equal(classifyCommitOrPrCommand("gh pr merge 123 --merge"), "pr-merge");
	assert.equal(isCommitOrPrCommand("gh pr merge 123 --squash --delete-branch"), true);
	assert.equal(isCommitOrPrCommand("gh pr merge 123 --merge"), true);
	assert.equal(classifyCommitOrPrCommand("gh pr merge 123 && rm -rf /"), null);
	assert.equal(classifyCommitOrPrCommand("gh pr merge 123; echo hi"), null);
	assert.equal(classifyCommitOrPrCommand("gh pr merge $(whoami)"), null);

	// evaluateCompletionGate reports pending post-edit gates
	const state = createDelegationState();
	recordFileMutation(state, DEFAULT_DELEGATION_CONFIG, "src/a.ts", 60, 100);
	assert.deepEqual(evaluateCompletionGate(state, DEFAULT_DELEGATION_CONFIG).pending, ["tests", "code-review"]);

	// Runtime integration: gh pr merge blocked when tests/review pending, allowed once verified
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Merge PR after verifying");

		const t0 = Date.now();
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "c1",
			status: "completed",
			role: "coder",
			startedAt: t0,
			finishedAt: t0 + 100,
			activitySummary: {
				editedFiles: [
					{ path: "src/a.ts", changedLines: 30, lastEditAt: t0 + 50 },
					{ path: "src/b.ts", changedLines: 30, lastEditAt: t0 + 60 },
				],
				passedCommands: [],
				lastEditAt: t0 + 60,
			},
		});

		const blockedMerge = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "gh pr merge 42 --squash --delete-branch" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blockedMerge?.block, true);
		assert.match(blockedMerge?.reason ?? "", /tests/i);
		assert.match(blockedMerge?.reason ?? "", /code-review/i);

		// Verify tests & review
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "c2",
			status: "completed",
			role: "coder",
			startedAt: t0 + 110,
			finishedAt: t0 + 150,
			activitySummary: {
				editedFiles: [],
				passedCommands: [{ command: "node --test", at: t0 + 130 }],
			},
		});
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "rev1",
			status: "completed",
			role: "reviewer",
			startedAt: t0 + 160,
			finishedAt: t0 + 200,
		});

		await withEnv({ PI_ALLOW_CAPABILITIES: "gh:write" }, async () => {
			const allowedMerge = await host.fire("tool_call", {
				toolName: "bash",
				input: { command: "gh pr merge 42 --merge" },
			});
			assert.equal(allowedMerge, undefined);
		});
	});
});

// --- 6. Role->model routing via subagent tool_call -------------------------

test("subagent tool_call resolves roles in-place, guards explicit overrides, handles fallback, and works when mode=off", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: {
					roles: {
						"custom-coder": { provider: "custom-prov", model: "custom-model", thinking: "low" },
					},
				},
			}),
		);

		const host = await startOrchestrator(cwd, {
			modelRegistry: {
				getProviderAuthStatus: (provider: string) =>
					provider === "opencode-go" ? { configured: true } : { configured: false },
			},
		});
		await runPrompt(host, "Implement the feature");

		// Single-run explore role injects provider/model/thinking/tools
		const exploreInput: Record<string, unknown> = { role: "explore", task: "find routes" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: exploreInput }), undefined);
		assert.equal(exploreInput.provider, "opencode-go");
		assert.equal(exploreInput.model, "deepseek-v4.1-flash");
		assert.equal(exploreInput.thinking, "medium");
		assert.deepEqual(exploreInput.tools, ["read", "grep", "find", "ls", "bash"]);

		// Single-run reviewer role inherits parent model (no provider/model set)
		const reviewerInput: Record<string, unknown> = { role: "reviewer", task: "review diff" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: reviewerInput }), undefined);
		assert.equal("provider" in reviewerInput, false);
		assert.equal("model" in reviewerInput, false);
		assert.equal(reviewerInput.thinking, "high");
		assert.deepEqual(reviewerInput.tools, ["read", "grep", "find", "ls", "bash"]);

		// Plan tasks[] resolves roles per step
		const planInput: Record<string, unknown> = {
			tasks: [
				{ id: "s1", role: "research", task: "read docs" },
				{ id: "s2", role: "coder", task: "implement", dependsOn: ["s1"] },
			],
		};
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: planInput }), undefined);
		const tasks = planInput.tasks as Record<string, unknown>[];
		assert.equal(tasks[0]?.provider, "opencode-go");
		assert.equal(tasks[0]?.model, "deepseek-v4.1-flash");
		assert.equal(tasks[0]?.thinking, "low");
		assert.deepEqual(tasks[0]?.tools, ["read", "grep", "find", "ls", "bash"]);
		assert.equal(tasks[1]?.provider, "opencode-go");
		assert.equal(tasks[1]?.model, "glm-5.3-flash");
		assert.equal(tasks[1]?.thinking, "high");

		// Unknown role rejected cleanly
		const unknownRes = (await host.fire("tool_call", {
			toolName: "subagent",
			input: { role: "wizard", task: "do magic" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(unknownRes?.block, true);
		assert.match(unknownRes?.reason ?? "", /explore/);
		assert.match(unknownRes?.reason ?? "", /reviewer/);

		// Explicit provider/model with role denied when prompt has no model mention
		const overrideRes = (await host.fire("tool_call", {
			toolName: "subagent",
			input: { role: "explore", provider: "dbx-claude", model: "model_service.models.1adp-opus-5-5", task: "search" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(overrideRes?.block, true);
		assert.match(overrideRes?.reason ?? "", /Omit provider\/model/);

		// Allowed when prompt mentions a model
		await runPrompt(host, "Use opus for explore on this search");
		const allowedWithMention: Record<string, unknown> = {
			role: "explore",
			provider: "dbx-claude",
			model: "model_service.models.1adp-opus-5-5",
			task: "search",
		};
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: allowedWithMention }), undefined);
		assert.equal(allowedWithMention.provider, "dbx-claude");
		assert.equal(allowedWithMention.model, "model_service.models.1adp-opus-5-5");

		// Allowed when !direct AND role routing still resolves when provider/model omitted
		await runPrompt(host, "!direct Run a check");
		const directOverride: Record<string, unknown> = {
			role: "explore",
			provider: "dbx-claude",
			model: "model_service.models.1adp-opus-5-5",
			task: "search",
		};
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: directOverride }), undefined);
		const directRouted: Record<string, unknown> = { role: "explore", task: "search" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: directRouted }), undefined);
		assert.equal(directRouted.provider, "opencode-go");
		assert.equal(directRouted.model, "deepseek-v4.1-flash");

		// Role routing still resolves even when mode: "off"
		await host.runCommand("delegation", "off");
		await runPrompt(host, "Normal prompt");
		const offRouted: Record<string, unknown> = { role: "coder", task: "write code" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: offRouted }), undefined);
		assert.equal(offRouted.provider, "opencode-go");
		assert.equal(offRouted.model, "glm-5.3-flash");
	});
});

test("built-in default missing auth falls back to inherited model while user-configured role passes through", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: {
					roles: {
						coder: { provider: "custom-no-auth", model: "custom-coder", thinking: "high" },
					},
				},
			}),
		);

		const host = await startOrchestrator(cwd, {
			modelRegistry: {
				getProviderAuthStatus: () => ({ configured: false }),
			},
		});
		await runPrompt(host, "Implement change");

		// Built-in explore falls back cleanly without setting provider/model
		const exploreInput: Record<string, unknown> = { role: "explore", task: "search" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: exploreInput }), undefined);
		assert.equal("provider" in exploreInput, false);
		assert.equal("model" in exploreInput, false);
		assert.equal(exploreInput.thinking, "medium");
		assert.deepEqual(exploreInput.tools, ["read", "grep", "find", "ls", "bash"]);
		assert.equal(host.notifications.filter((n) => /falling back/i.test(n.message)).length, 1);

		// Second explore call does not duplicate fallback notification
		const exploreInput2: Record<string, unknown> = { role: "explore", task: "search again" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: exploreInput2 }), undefined);
		assert.equal(host.notifications.filter((n) => /falling back/i.test(n.message)).length, 1);

		// User-configured coder still passes its configured provider/model through
		const coderInput: Record<string, unknown> = { role: "coder", task: "code" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: coderInput }), undefined);
		assert.equal(coderInput.provider, "custom-no-auth");
		assert.equal(coderInput.model, "custom-coder");
	});
});

// --- 7. Post-edit test + thresholded code-review gates --------------------

test("doc-only edit does not arm tests or review gate", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Update docs");
		await host.fire("tool_call", { toolName: "read", input: { path: "README.md" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "README.md" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "README.md", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "README.md", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		const commitCheck = await host.fire("tool_call", { toolName: "bash", input: { command: "git commit -m 'docs'" } });
		assert.equal(commitCheck, undefined);
		const settle = await fireBoundary(host);
		assert.notEqual(settle.continue, true);
	});
});

test("single small .ts edit arms tests gate only, ignores weak/stale test runs, and clears on coder pass", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Fix one bug");
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
		});
		const editAt = Date.now();
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		// git commit blocked for tests (not code-review)
		const commitBlocked = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'fix'" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(commitBlocked?.block, true);
		assert.match(commitBlocked?.reason ?? "", /test/i);
		assert.doesNotMatch(commitBlocked?.reason ?? "", /review/i);

		// Weak command / dev server / stale command before edit must NOT clear tests gate
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "r1",
			status: "completed",
			role: "coder",
			startedAt: editAt - 500,
			finishedAt: editAt + 500,
			activitySummary: {
				editedFiles: [],
				passedCommands: [
					{ command: "node --test || true", at: editAt + 100 },
					{ command: "uvicorn app:main", at: editAt + 200 },
					{ command: "node --test", at: editAt - 100 },
				],
			},
		});
		const stillBlocked = await fireBoundary(host);
		assert.equal(stillBlocked.continue, true);
		assert.ok(
			stillBlocked.entries.some(
				(e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate",
			),
		);

		// Valid passing test run after last edit clears tests gate
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "r2",
			status: "completed",
			role: "coder",
			startedAt: editAt + 600,
			finishedAt: editAt + 900,
			activitySummary: {
				editedFiles: [],
				passedCommands: [{ command: "node --test", at: editAt + 800 }],
			},
		});

		const commitAllowed = await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'fix'" },
		});
		assert.equal(commitAllowed, undefined);

		const settleAllowed = await fireBoundary(host);
		assert.notEqual(settleAllowed.continue, true);

		// Successful git commit clears dirty state
		await host.fire("tool_result", {
			toolName: "bash",
			input: { command: "git commit -m 'fix'" },
			isError: false,
			content: [],
		});
	});
});

test("multi-file or large edit arms tests + review gates, requires fresh reviewer completion, and respects override & settleAttemptCap", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement multi-file change");

		const t0 = Date.now();
		// Coder subagent edits 2 files and runs passing tests
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "c1",
			status: "completed",
			role: "coder",
			startedAt: t0,
			finishedAt: t0 + 1000,
			activitySummary: {
				editedFiles: [
					{ path: "src/one.ts", changedLines: 10 },
					{ path: "src/two.ts", changedLines: 10 },
				],
				passedCommands: [{ command: "pytest -q", at: t0 + 900 }],
				lastEditAt: t0 + 500,
			},
		});

		// Tests passed, so only code-review remains pending
		const blocked = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'feat'" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blocked?.block, true);
		assert.match(blocked?.reason ?? "", /review/i);

		// Stale reviewer started BEFORE lastReviewEditAt does NOT clear review gate
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "rev-stale",
			status: "completed",
			role: "reviewer",
			startedAt: t0 + 100,
			finishedAt: t0 + 1100,
		});
		assert.equal(
			((await host.fire("tool_call", { toolName: "bash", input: { command: "git push" } })) as { block?: boolean })
				?.block,
			true,
		);

		// Failed reviewer does NOT clear review gate
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "rev-fail",
			status: "failed",
			role: "reviewer",
			startedAt: t0 + 1200,
			finishedAt: t0 + 1300,
		});
		assert.equal(
			((await host.fire("tool_call", { toolName: "bash", input: { command: "gh pr create" } })) as { block?: boolean })
				?.block,
			true,
		);

		// orchestrator_override skips one settle block cleanly
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "testing override" });
		const overriddenSettle = await fireBoundary(host);
		assert.notEqual(overriddenSettle.continue, true);

		// Next settles hit settleAttemptCap (2) then fail open
		const b1 = await fireBoundary(host);
		assert.equal(b1.continue, true);
		const b2 = await fireBoundary(host);
		assert.equal(b2.continue, true);
		const capOpen = await fireBoundary(host);
		assert.notEqual(capOpen.continue, true);

		// Fresh completed reviewer clears review gate -> commit succeeds & clears dirty state
		host.pi.events.emit(ORCHESTRATION_EVENTS.runSettled, {
			runId: "rev-ok",
			status: "completed",
			role: "reviewer",
			startedAt: t0 + 1400,
			finishedAt: t0 + 1600,
		});
		assert.equal(
			await host.fire("tool_call", { toolName: "bash", input: { command: "git commit -m 'feat'" } }),
			undefined,
		);
		await host.fire("tool_result", {
			toolName: "bash",
			input: { command: "git commit -m 'feat'" },
			isError: false,
			content: [],
		});

		// Dirty state cleared -> next settle passes
		await runPrompt(host, "Next task");
		const cleanSettle = await fireBoundary(host);
		assert.notEqual(cleanSettle.continue, true);
	});
});

// --- 8. Child worker exemption ---------------------------------------------

test("delegated worker sessions are completely inert to parent delegation guardrails", async () => {
	await withTempDir(async (cwd) => {
		const worker = await startOrchestrator(cwd, { role: "worker" });
		const { sections } = await runPrompt(worker, "Do worker tasks");
		assert.equal(sections[DELEGATION_SECTION], undefined);

		// Worker can read/edit/write/bash freely
		for (let i = 0; i < 10; i += 1) {
			assert.equal(await worker.fire("tool_call", { toolName: "read", input: { path: `f${i}.ts` } }), undefined);
		}
		assert.equal(
			await worker.fire("tool_call", { toolName: "write", input: { path: "src/w.ts", content: "x" } }),
			undefined,
		);
		assert.equal(
			await worker.fire("tool_call", { toolName: "edit", input: { path: "src/x.ts", oldText: "a", newText: "b" } }),
			undefined,
		);
		assert.equal(
			await worker.fire("tool_call", { toolName: "bash", input: { command: "npm test" } }),
			undefined,
		);
		await worker.fire("tool_result", {
			toolName: "write",
			input: { path: "src/w.ts", content: "x" },
			isError: false,
			content: [],
		});

		const settle = await fireBoundary(worker);
		assert.notEqual(settle.continue, true);
		assert.equal(worker.commands.has("delegation"), false);
	});
});

// --- 9. before_agent_start section injection without systemPrompt ----------

test("before_agent_start injects sections.delegation on user prompts without setting systemPrompt", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		const { event, res, sections } = await runPrompt(host, "Implement a new module");
		const returned = res as { systemPrompt?: unknown; message?: { customType?: string; content?: string; display?: boolean } } | undefined;
		assert.equal(returned?.systemPrompt, undefined);
		assert.equal(returned?.message?.customType, "orchestrator-delegation-turn");
		assert.equal(returned?.message?.display, false);
		assert.match(returned?.message?.content ?? "", /Mode: implement \(direct discovery budget: 4\)\./);
		assert.equal(event.systemPrompt, "base system prompt");
		assert.equal(typeof sections[DELEGATION_SECTION], "string");
		assert.match(sections[DELEGATION_SECTION]!, /explore/);
		assert.match(sections[DELEGATION_SECTION]!, /coder/);
		assert.match(sections[DELEGATION_SECTION]!, /reviewer/);
		assert.match(sections[DELEGATION_SECTION]!, /Skill override:.*enforce.*subagent/);
	});
});

// --- 10. /delegation command -----------------------------------------------

test("/delegation command toggles modes, reloads on-disk config, and outputs status and --json", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement task");

		await host.runCommand("delegation");
		const statusText = String(host.messages.at(-1)?.message.content ?? "");
		assert.match(statusText, /enforce/);
		assert.match(statusText, /explore/);

		// On-disk config updates must be reflected immediately on /delegation and /delegation --json
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				delegation: {
					roles: {
						explore: { provider: "custom-reloaded", model: "fast-reloaded", thinking: "low" },
					},
				},
			}),
		);
		await host.runCommand("delegation");
		const reloadedText = String(host.messages.at(-1)?.message.content ?? "");
		assert.match(reloadedText, /custom-reloaded\/fast-reloaded/);

		await host.runCommand("delegation", "warn");
		assert.match(String(host.messages.at(-1)?.message.content ?? ""), /warn/);

		await host.runCommand("delegation", "--json");
		const parsed = JSON.parse(String(host.messages.at(-1)?.message.content ?? "")) as {
			mode: string;
			state: { turnMode: string };
			roles: Record<string, { provider?: string; model?: string }>;
		};
		assert.equal(parsed.mode, "warn");
		assert.equal(parsed.state.turnMode, "implement");
		assert.equal(parsed.roles.explore?.provider, "custom-reloaded");
		assert.equal(parsed.roles.explore?.model, "fast-reloaded");
	});
});

test("/delegation reloads orchestrator-delegation.json on disk immediately after session_start without before_agent_start", async () => {
	await withTempDir(async (cwd) => {
		const agentDir = process.env.PI_CODING_AGENT_DIR!;
		await mkdir(agentDir, { recursive: true });
		const globalConfigPath = path.join(agentDir, DELEGATION_CONFIG_BASENAME);
		await writeFile(
			globalConfigPath,
			JSON.stringify({
				roles: {
					explore: { provider: "initial-prov", model: "initial-model", thinking: "low" },
				},
			}),
		);

		const host = await startOrchestrator(cwd);

		// Modify orchestrator-delegation.json on disk after session_start without firing before_agent_start
		await writeFile(
			globalConfigPath,
			JSON.stringify({
				roles: {
					explore: { provider: "updated-prov", model: "updated-model", thinking: "high" },
					"custom-role": { provider: "custom-p", model: "custom-m", thinking: "medium", description: "Added on disk" },
				},
			}),
		);

		await host.runCommand("delegation");
		const statusText = String(host.messages.at(-1)?.message.content ?? "");
		assert.match(statusText, /updated-prov\/updated-model/);
		assert.match(statusText, /custom-role: custom-p\/custom-m/);
		assert.doesNotMatch(statusText, /initial-prov\/initial-model/);

		await host.runCommand("delegation", "--json");
		const parsed = JSON.parse(String(host.messages.at(-1)?.message.content ?? "")) as {
			roles: Record<string, { provider?: string; model?: string; thinking?: string }>;
		};
		assert.equal(parsed.roles.explore?.provider, "updated-prov");
		assert.equal(parsed.roles.explore?.model, "updated-model");
		assert.equal(parsed.roles.explore?.thinking, "high");
		assert.equal(parsed.roles["custom-role"]?.provider, "custom-p");
	});
});

// --- Pure helpers smoke tests ----------------------------------------------

test("pure delegation helpers verify commands and gate state accurately", () => {
	const state = createDelegationState();
	const cfg = DEFAULT_DELEGATION_CONFIG;
	resetTurnState(state, classifyTurn("Implement", cfg));

	assert.equal(isCommitOrPrCommand("git commit -m 'x'"), true);
	assert.equal(isCommitOrPrCommand("git --no-pager -C /repo push origin main"), true);
	assert.equal(isCommitOrPrCommand("gh pr create --fill"), true);
	assert.equal(isCommitOrPrCommand("git status"), false);

	assert.equal(isVerifyCommand("node --test foo.test.ts", cfg), true);
	assert.equal(isVerifyCommand("custom-runner --all", cfg, "custom-runner"), true);
	assert.equal(isVerifyCommand("node --test || true", cfg), false);
	assert.equal(isVerifyCommand("uvicorn main:app", cfg), false);

	recordFileMutation(state, cfg, "src/a.ts", 60, 100);
	assert.deepEqual(evaluateCompletionGate(state, cfg).pending, ["tests", "code-review"]);
	assert.equal(recordPassedCommand(state, cfg, "node --test", 90), false);
	assert.equal(recordPassedCommand(state, cfg, "node --test", 110), true);
	assert.deepEqual(evaluateCompletionGate(state, cfg).pending, ["code-review"]);

	recordChildSettled(state, cfg, {
		runId: "r-sec",
		status: "completed",
		role: "security-reviewer",
		startedAt: 100,
		finishedAt: 150,
	});
	assert.deepEqual(evaluateCompletionGate(state, cfg).pending, []);

	recordSteer(state, cfg, "subagent_interrupt", { id: "r1" });
	assert.equal(state.escalationUnlocked, false);
	clearDirtyState(state);
	assert.equal(state.testsRequired, false);
	assert.equal(state.reviewRequired, false);
});

// --- Regression tests for code-review findings (1-7) ----------------------

test("Fix 1: discovery budget, maxEditedFilesPerTurn, and escalationUnlocked persist across assistant turn_start roundtrips and reset only on next user prompt", async () => {
	await withTempDir(async (cwd) => {
		// Pin the pre-R2 1-file cap: this test's subject is state persistence across
		// turn_start, not the cap default (the R2 default of 2 has its own matrix).
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, delegation: { softFirstOffense: false, maxEditedFilesPerTurn: 1 } }),
		);
		const host = await startOrchestrator(cwd);
		// Security mode: discoveryBudget = 2
		await runPrompt(host, "Audit auth for security issues");

		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } }), undefined);
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "read", input: { path: "src/b.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/b.ts" }, isError: false, content: [] });

		// Simulate assistant tool-call roundtrip firing turn_start without a new before_agent_start
		await host.fire("turn_start", { turnIndex: 1 });
		await host.fire("turn_start", { turnIndex: 2 });

		// Discovery budget MUST still be exhausted across turn_start iterations
		const thirdRead = (await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } })) as
			| { block?: boolean }
			| undefined;
		assert.equal(thirdRead?.block, true);

		// Edit 1 file, then fire another turn_start; 2nd file edit MUST still be blocked
		assert.equal(
			await host.fire("tool_call", { toolName: "edit", input: { path: "src/a.ts", oldText: "1", newText: "2" } }),
			undefined,
		);
		await host.fire("turn_start", { turnIndex: 3 });
		const secondFileEdit = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/b.ts", oldText: "1", newText: "2" },
		})) as { block?: boolean } | undefined;
		assert.equal(secondFileEdit?.block, true);

		// Unlock via 2 steers -> escalationUnlocked must persist across turn_start
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "r-persist",
			status: "running",
			at: Date.now(),
		});
		await host.fire("tool_call", { toolName: "subagent_interrupt", input: { id: "r-persist" } });
		await host.fire("tool_call", { toolName: "subagent_resume", input: { id: "r-persist", task: "retry" } });
		await host.fire("turn_start", { turnIndex: 4 });
		assert.equal(
			await host.fire("tool_call", { toolName: "write", input: { path: "src/c.ts", content: "export const c = 1;\n" } }),
			undefined,
		);

		// Next user prompt (before_agent_start) resets discovery, editedFilesThisTurn, and escalationUnlocked
		await runPrompt(host, "Implement another fix");
		assert.equal(await host.fire("tool_call", { toolName: "read", input: { path: "src/c.ts" } }), undefined);
		const relockedWrite = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/d.ts", content: "export const d = 1;\n" },
		})) as { block?: boolean } | undefined;
		assert.equal(relockedWrite?.block, true);
	});
});

test("Fix 2a: agent_before_settle parks cleanly when waitForSubagents is enabled and a live run exists", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { waitForSubagents: true, openTodos: false, repeatedFailure: false, loops: false },
			}),
		);
		const branch: Record<string, unknown>[] = [];
		const host = await startOrchestrator(cwd, { branch });
		await runPrompt(host, "Implement change");

		// Dirty code edit arms delegation tests gate
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/app.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		// Active live run starts
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "live-1",
			status: "running",
			at: Date.now(),
		});

		const boundary = await fireBoundary(host);
		assert.notEqual(boundary.continue, true);
		assert.equal(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
			false,
		);
	});
});

test("Fix 2b: verification.command passing on agent_before_settle satisfies delegation tests gate without contradictory block", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { openTodos: false, repeatedFailure: false, loops: false },
				verification: { command: "node --test" },
			}),
		);
		const branch: Record<string, unknown>[] = [
			{
				type: "message",
				id: "tc1",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "src/app.ts" } }],
				},
			},
			{
				type: "message",
				id: "tr1",
				message: {
					role: "toolResult",
					toolCallId: "e1",
					toolName: "edit",
					isError: false,
					content: [{ type: "text", text: "ok" }],
				},
			},
		];
		const host = await startOrchestrator(cwd, {
			branch,
			exec: async () => ({ code: 0, stdout: "pass 4", stderr: "", killed: false, truncated: false }),
		});
		await runPrompt(host, "Fix bug");
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/app.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		const boundary = await fireBoundary(host);
		const gateEntry = boundary.entries.find(
			(e) => (e as { customType?: string }).customType === "orchestrator-gate",
		) as { data?: { verification?: { status?: string } } } | undefined;
		assert.equal(gateEntry?.data?.verification?.status, "passed");
		assert.equal(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
			false,
		);
		for (const entry of boundary.entries) {
			branch.push(entry as Record<string, unknown>);
		}
		const secondBoundary = await fireBoundary(host);
		assert.notEqual(secondBoundary.continue, true);
	});
});

test("Fix 4: recordSteer tracks resumeOf lineage and rejects unknown run IDs", async () => {
	await withTempDir(async (cwd) => {
		await pinHardFirstOffense(cwd);
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement fix");
		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });

		// Unrecognized run IDs must NOT increment or unlock
		await host.fire("tool_call", { toolName: "subagent_resume", input: { id: "unknown-run", task: "continue" } });
		await host.fire("tool_call", { toolName: "subagent_interrupt", input: { id: "unknown-run" } });
		const blockedAfterUnknown = (await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "x" },
		})) as { block?: boolean } | undefined;
		assert.equal(blockedAfterUnknown?.block, true);

		// Register run1, then mix subagent_resume + resumeOf lineage interrupt to unlock
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "run1",
			status: "running",
			at: Date.now(),
		});
		await host.fire("tool_call", { toolName: "subagent_resume", input: { id: "run1", task: "continue" } });
		host.pi.events.emit(ORCHESTRATION_EVENTS.runStarted, {
			runId: "run2",
			status: "running",
			resumeOf: "run1",
			at: Date.now(),
		});
		await host.fire("tool_call", { toolName: "subagent_interrupt", input: { id: "run2" } });
		assert.ok(host.notifications.some((n) => /unlocked/i.test(n.message)));

		const allowedAfterLineage = await host.fire("tool_call", {
			toolName: "write",
			input: { path: "src/new.ts", content: "export const x = 1;\n" },
		});
		assert.equal(allowedAfterLineage, undefined);
	});
});

test("Fix 5a: trusted project without .pi/orchestrator.json registers orchestrator_override and skips commit or settle block once", async () => {
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd, { trusted: true });
		assert.equal(host.tools.has(GATE_OVERRIDE_TOOL), true);

		await runPrompt(host, "Implement fix");
		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/a.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		// Grant override -> skips 1 blocked git commit
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "skip commit gate once" });
		assert.equal(
			await host.fire("tool_call", { toolName: "bash", input: { command: "git commit -m 'wip'" } }),
			undefined,
		);
		// Override is consumed; subsequent commit is blocked again
		const secondCommit = (await host.fire("tool_call", {
			toolName: "bash",
			input: { command: "git commit -m 'wip2'" },
		})) as { block?: boolean } | undefined;
		assert.equal(secondCommit?.block, true);

		// Grant override -> skips 1 blocked agent_before_settle
		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "skip settle gate once" });
		const settled = await fireBoundary(host);
		assert.notEqual(settled.continue, true);
		const nextSettled = await fireBoundary(host);
		assert.equal(nextSettled.continue, true);
	});
});

test("Fix 5b: consuming orchestrator_override on a loop-breaker block does not skip a subsequent delegation settlement gate", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({
				version: 1,
				block: { loops: true, openTodos: false, repeatedFailure: false },
			}),
		);
		const branch: Record<string, unknown>[] = [];
		const host = await startOrchestrator(cwd, { trusted: true, branch });
		await runPrompt(host, "Investigate and fix");

		// Trigger loop-breaker with 2 identical failing read-only git status calls; 3rd call blocks
		for (let i = 0; i < 2; i += 1) {
			const call = { toolName: "bash", toolCallId: `loop-${i}`, input: { command: "git status" } };
			assert.equal(await host.fire("tool_call", call), undefined);
			await host.fire("tool_result", {
				...call,
				isError: true,
				content: [{ type: "text", text: "fatal: not a git repository" }],
			});
		}

		// 3rd call is blocked by loop breaker; grant override and let it run (consuming pendingOverride)
		const loopBlocked = (await host.fire("tool_call", {
			toolName: "bash",
			toolCallId: "loop-2",
			input: { command: "git status" },
		})) as { block?: boolean } | undefined;
		assert.equal(loopBlocked?.block, true);

		await host.callTool(GATE_OVERRIDE_TOOL, { reason: "retry git status once" });
		const loopOverridden = await host.fire("tool_call", {
			toolName: "bash",
			toolCallId: "loop-4",
			input: { command: "git status" },
		});
		assert.equal(loopOverridden, undefined);

		// Now make a dirty code edit -> delegation settlement gate MUST still block
		await host.fire("tool_call", { toolName: "read", input: { path: "src/app.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/app.ts" }, isError: false, content: [] });
		await host.fire("tool_call", { toolName: "edit", input: { path: "src/app.ts", oldText: "a", newText: "b" } });
		await host.fire("tool_result", {
			toolName: "edit",
			input: { path: "src/app.ts", oldText: "a", newText: "b" },
			isError: false,
			content: [],
		});

		const boundary = await fireBoundary(host);
		assert.equal(boundary.continue, true);
		assert.ok(
			boundary.entries.some((e) => (e as { customType?: string }).customType === "orchestrator-delegation-gate"),
		);
	});
});

test("Fix 5c: untrusted project with .pi/orchestrator.json and no pending gate does NOT register orchestrator_override", async () => {
	await withTempDir(async (cwd) => {
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, block: { openTodos: true, loops: true } }),
		);
		const host = await startOrchestrator(cwd, { trusted: false });
		assert.equal(host.tools.has(GATE_OVERRIDE_TOOL), false);
		await runPrompt(host, "Hello");
		assert.equal(host.tools.has(GATE_OVERRIDE_TOOL), false);
	});
});

test("Fix 6: relative read and absolute edit for the same file resolve against cwd and count as 1 file", async () => {
	await withTempDir(async (cwd) => {
		// Pin the pre-R2 1-file cap: this test's subject is path normalization, not
		// the cap default (the R2 default of 2 has its own matrix).
		await mkdir(path.join(cwd, ".pi"), { recursive: true });
		await writeFile(
			path.join(cwd, ".pi", "orchestrator.json"),
			JSON.stringify({ version: 1, delegation: { softFirstOffense: false, maxEditedFilesPerTurn: 1 } }),
		);
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Fix one file");

		await host.fire("tool_call", { toolName: "read", input: { path: "src/a.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/a.ts" }, isError: false, content: [] });

		// Editing absolute path of the same file must be ALLOWED
		const absEdit = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: path.join(cwd, "src/a.ts"), oldText: "a", newText: "b" },
		});
		assert.equal(absEdit, undefined);

		// Editing relative path of the same file again counts as the same 1 file
		const relEdit = await host.fire("tool_call", {
			toolName: "edit",
			input: { path: "src/a.ts", oldText: "b", newText: "c" },
		});
		assert.equal(relEdit, undefined);

		// Reading & editing a distinct file in the same turn is still blocked (maxEditedFilesPerTurn = 1)
		await host.fire("tool_call", { toolName: "read", input: { path: "src/b.ts" } });
		await host.fire("tool_result", { toolName: "read", input: { path: "src/b.ts" }, isError: false, content: [] });
		const secondFile = (await host.fire("tool_call", {
			toolName: "edit",
			input: { path: path.join(cwd, "src/b.ts"), oldText: "x", newText: "y" },
		})) as { block?: boolean } | undefined;
		assert.equal(secondFile?.block, true);
	});
});

test("Fix 7: per-file lastEditAt ignores trailing doc edit and queued reviewer uses startedAt >= lastReviewEditAt", () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;

	// 7a: code edit at t=100, passing tests at t=200, doc edit at t=300 -> testsVerified stays true
	const s1 = createDelegationState();
	recordChildSettled(s1, cfg, {
		runId: "c1",
		status: "completed",
		role: "coder",
		startedAt: 50,
		finishedAt: 350,
		activitySummary: {
			editedFiles: [
				{ path: "src/app.ts", changedLines: 10, lastEditAt: 100 },
				{ path: "README.md", changedLines: 5, lastEditAt: 300 },
			],
			passedCommands: [{ command: "node --test", at: 200 }],
			lastEditAt: 300,
		},
	});
	assert.equal(s1.testsRequired, true);
	assert.equal(s1.testsVerified, true);

	// 7b: queued reviewer createdAt=50, code edit at t=100, startedAt=150, finishedAt=200 -> reviewVerified becomes true
	const s2 = createDelegationState();
	recordFileMutation(s2, cfg, "src/app.ts", 60, 100);
	assert.equal(s2.reviewRequired, true);
	assert.equal(s2.reviewVerified, false);

	recordChildSettled(s2, cfg, {
		runId: "rev-queued",
		status: "completed",
		role: "reviewer",
		startedAt: 150,
		finishedAt: 200,
	});
	assert.equal(s2.reviewVerified, true);
});

// --- Regression tests for code-review high-confidence fixes (1-4) ---------

test("Fix 1 (review): isSafeGitFetchArgs uses strict allowlist and blocks long-flag prefixes and mutating flags", () => {
	const allowed = [
		"git fetch",
		"git fetch origin",
		"git fetch origin dev",
		"git fetch origin refs/heads/dev",
		"git fetch --tags",
		"git fetch --all",
		"git fetch --dry-run origin",
		"git fetch -q origin dev",
		"git fetch -vt --no-tags origin",
		"git fetch --depth=1 origin dev",
		"git fetch --depth 1 origin dev",
		"git fetch --shallow-since=2026-01-01 origin",
		"git fetch --shallow-exclude v1.0.0 origin",
		"git fetch --deepen=2 origin",
		"git fetch --no-write-fetch-head --no-auto-gc --no-recurse-submodules origin",
		"git fetch --ipv4 --progress origin",
		"git fetch -- origin dev",
	];
	for (const cmd of allowed) {
		assert.equal(isReadOnlyBashAllowed(cmd), true, `expected allowed: ${cmd}`);
	}

	const denied = [
		'git fetch --upload-pac="id"',
		'git fetch --upload-pack="id" origin',
		"git fetch --forc origin",
		"git fetch --force origin",
		"git fetch --refma=refs/heads/*:refs/heads/*",
		"git fetch --refmap=refs/heads/*:refs/heads/*",
		"git fetch --prune-t",
		"git fetch --prune-tags",
		"git fetch --update-head-o origin",
		"git fetch --update-head-ok origin",
		"git fetch --set-upstream origin dev",
		"git fetch --server-option=x origin",
		"git fetch --all=1",
		"git fetch --depth -1",
		"git fetch --depth=a:b",
		"git fetch --depth",
		"git fetch -o foo origin",
		"git fetch -f origin",
		"git fetch -p",
		"git fetch -P",
		"git fetch -u origin dev",
		"git fetch -k origin",
		"git fetch -j 4 origin",
		"git fetch - origin",
		"git fetch origin dev:dev",
		"git fetch origin +refs/heads/*:refs/heads/*",
		"git fetch origin :branch",
		"git fetch -- origin dev:dev",
	];
	for (const cmd of denied) {
		assert.equal(isReadOnlyBashAllowed(cmd), false, `expected denied: ${cmd}`);
	}
});

test("Fix 2 (review): gh auth status blocks --show-token=..., prefixes, and short-flag clusters containing t", () => {
	const allowed = [
		"gh auth status",
		"gh auth status -a",
		"gh auth status --active",
		"gh auth status -h github.com",
		"gh auth status --hostname github.com",
		"gh auth status --hostname=github.com",
		"gh auth status -hhostWithT",
		"gh auth status -- --show-token",
	];
	for (const cmd of allowed) {
		assert.equal(isReadOnlyBashAllowed(cmd), true, `expected allowed: ${cmd}`);
	}

	const denied = [
		"gh auth status --show-token=true",
		"gh auth status --show-token=1",
		"gh auth status --show-token=false",
		"gh auth status --show-t",
		"gh auth status --show-token",
		"gh auth status -t",
		"gh auth status -at",
		"gh auth status -ta",
		"gh auth status -ath",
	];
	for (const cmd of denied) {
		assert.equal(isReadOnlyBashAllowed(cmd), false, `expected denied: ${cmd}`);
	}
});

test("Fix 3 (review): evaluateSubagentCall allows role + explicit provider/model only when allowExplicitModelOverride is true", () => {
	const state = createDelegationState();
	const cfg = DEFAULT_DELEGATION_CONFIG;
	resetTurnState(state, classifyTurn("Continue the task after wake", cfg));
	assert.equal(state.promptHasModelMention, false);

	const coderInput: Record<string, unknown> = {
		role: "coder",
		provider: "opencode-go",
		model: "glm-5.3-flash",
		task: "implement ticket",
	};

	const blockedDefault = evaluateSubagentCall(state, cfg, { ...coderInput });
	assert.equal(blockedDefault.allowed, false);
	assert.equal(blockedDefault.kind, "explicit-override");

	const blockedFalse = evaluateSubagentCall(state, cfg, { ...coderInput }, { allowExplicitModelOverride: false });
	assert.equal(blockedFalse.allowed, false);
	assert.equal(blockedFalse.kind, "explicit-override");

	const allowedOverride = evaluateSubagentCall(state, cfg, coderInput, { allowExplicitModelOverride: true });
	assert.equal(allowedOverride.allowed, true);
	assert.equal(allowedOverride.patches.length, 1);
	assert.equal(allowedOverride.patches[0]?.thinking, "high");
	assert.equal(allowedOverride.patches[0]?.provider, undefined);
	assert.equal(allowedOverride.patches[0]?.model, undefined);

	// Role with tools default still patches missing tools while preserving explicit provider/model
	const exploreInput: Record<string, unknown> = {
		role: "explore",
		provider: "opencode-go",
		model: "model_service.models.1adp-gemini-4-neon",
		task: "triage",
	};
	const allowedExplore = evaluateSubagentCall(state, cfg, exploreInput, { allowExplicitModelOverride: true });
	assert.equal(allowedExplore.allowed, true);
	assert.deepEqual(allowedExplore.patches[0]?.tools, ["read", "grep", "find", "ls", "bash"]);
	assert.equal(allowedExplore.patches[0]?.thinking, "medium");
});

// --- Ticket #02: Mandatory role, resilient fan-out patching, fork gating ---

test("Ticket 02 (RB-2): enforce mode denies single and tasks[] subagent calls omitting role, while !direct, warn, and off allow them", async () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;
	const expectedRoles = Object.keys(cfg.roles).sort();

	// Pure unit checks in enforce mode (outside !direct)
	const enforceState = createDelegationState();
	resetTurnState(enforceState, classifyTurn("Implement feature", cfg));

	const singleMissing = evaluateSubagentCall(enforceState, cfg, { task: "find files" });
	assert.equal(singleMissing.allowed, false);
	assert.equal(singleMissing.patches.length, 0);
	for (const role of expectedRoles) {
		assert.match(singleMissing.reason ?? "", new RegExp(role), `reason must list valid role ${role}`);
	}

	const singleEmptyRole = evaluateSubagentCall(enforceState, cfg, { role: "   ", task: "find files" });
	assert.equal(singleEmptyRole.allowed, false);
	assert.equal(singleEmptyRole.patches.length, 0);
	for (const role of expectedRoles) {
		assert.match(singleEmptyRole.reason ?? "", new RegExp(role));
	}

	const fanoutInput: Record<string, unknown> = {
		tasks: [
			{ id: "s1", task: "a", role: "explore" },
			{ id: "s2", task: "b" },
		],
	};
	const fanoutMissing = evaluateSubagentCall(enforceState, cfg, fanoutInput);
	assert.equal(fanoutMissing.allowed, false);
	assert.equal(fanoutMissing.patches.length, 0);
	for (const role of expectedRoles) {
		assert.match(fanoutMissing.reason ?? "", new RegExp(role));
	}

	// !direct allows omitting role on both single and fan-out calls
	const directState = createDelegationState();
	resetTurnState(directState, classifyTurn("!direct Run subagents directly", cfg));
	assert.equal(evaluateSubagentCall(directState, cfg, { task: "find files" }).allowed, true);
	const directMixed = evaluateSubagentCall(directState, cfg, {
		tasks: [{ task: "a", role: "explore" }, { task: "b" }],
	});
	assert.equal(directMixed.allowed, true);
	assert.equal(directMixed.patches.length, 1);
	assert.equal(directMixed.patches[0]?.role, "explore");

	// warn and off modes allow omitting role (not blocked)
	for (const mode of ["warn", "off"] as const) {
		const modeCfg = { ...cfg, mode };
		const modeState = createDelegationState();
		resetTurnState(modeState, classifyTurn("Implement feature", modeCfg));
		assert.equal(evaluateSubagentCall(modeState, modeCfg, { task: "find files" }).allowed, true);
		const modeMixed = evaluateSubagentCall(modeState, modeCfg, {
			tasks: [{ task: "a", role: "explore" }, { task: "b" }],
		});
		assert.equal(modeMixed.allowed, true);
		assert.equal(modeMixed.patches.length, 1);
		assert.equal(modeMixed.patches[0]?.role, "explore");
	}

	// Runtime integration check via orchestrator tool_call hook
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement feature");

		const blockedSingle = (await host.fire("tool_call", {
			toolName: "subagent",
			input: { task: "search code" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blockedSingle?.block, true);
		assert.match(blockedSingle?.reason ?? "", /explore/);

		const runtimeFanout: Record<string, unknown> = {
			tasks: [{ task: "a", role: "explore" }, { task: "b" }],
		};
		const blockedFanout = (await host.fire("tool_call", {
			toolName: "subagent",
			input: runtimeFanout,
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blockedFanout?.block, true);
		assert.match(blockedFanout?.reason ?? "", /coder/);
		// Blocked call must not mutate valid sibling entries
		const step0 = (runtimeFanout.tasks as Record<string, unknown>[])[0]!;
		assert.equal("provider" in step0, false);

		// Under !direct, runtime allows omitting role
		await runPrompt(host, "!direct search code");
		assert.equal(
			await host.fire("tool_call", { toolName: "subagent", input: { task: "search code" } }),
			undefined,
		);

		// Under warn and off modes, runtime allows omitting role
		await host.runCommand("delegation", "warn");
		await runPrompt(host, "Implement feature");
		assert.equal(
			await host.fire("tool_call", { toolName: "subagent", input: { task: "search code" } }),
			undefined,
		);

		await host.runCommand("delegation", "off");
		await runPrompt(host, "Implement feature");
		assert.equal(
			await host.fire("tool_call", { toolName: "subagent", input: { task: "search code" } }),
			undefined,
		);
	});
});

test("Ticket 02 (RB-2): warn and off modes preserve valid sibling patches in tasks[] alongside an unknown role, while enforce denies", async () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;

	// enforce mode still denies unknown role in tasks[]
	const enforceState = createDelegationState();
	resetTurnState(enforceState, classifyTurn("Implement feature", cfg));
	const enforceRes = evaluateSubagentCall(enforceState, cfg, {
		tasks: [
			{ task: "a", role: "explore" },
			{ task: "b", role: "wizard" },
		],
	});
	assert.equal(enforceRes.allowed, false);
	assert.equal(enforceRes.kind, "unknown-role");
	assert.equal(enforceRes.patches.length, 0);

	// warn and off modes allow and preserve valid sibling patches regardless of order
	for (const mode of ["warn", "off"] as const) {
		const modeCfg = { ...cfg, mode };
		const state = createDelegationState();
		resetTurnState(state, classifyTurn("Implement feature", modeCfg));

		// Unknown role BEFORE valid role
		const unknownFirst = evaluateSubagentCall(state, modeCfg, {
			tasks: [
				{ id: "s1", task: "magic", role: "wizard" },
				{ id: "s2", task: "search", role: "explore" },
			],
		});
		assert.equal(unknownFirst.allowed, true);
		assert.equal(unknownFirst.patches.length, 1);
		assert.equal(unknownFirst.patches[0]?.role, "explore");
		assert.equal(unknownFirst.patches[0]?.provider, "opencode-go");
		assert.equal(unknownFirst.patches[0]?.model, "deepseek-v4.1-flash");
		assert.match(unknownFirst.reason ?? "", /wizard/);

		// Valid role BEFORE unknown role
		const validFirst = evaluateSubagentCall(state, modeCfg, {
			tasks: [
				{ id: "s1", task: "search", role: "explore" },
				{ id: "s2", task: "magic", role: "wizard" },
			],
		});
		assert.equal(validFirst.allowed, true);
		assert.equal(validFirst.patches.length, 1);
		assert.equal(validFirst.patches[0]?.role, "explore");
		assert.match(validFirst.reason ?? "", /wizard/);
	}

	// Runtime integration: warn mode surfaces warning AND patches valid sibling; off mode patches valid sibling
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await host.runCommand("delegation", "warn");
		await runPrompt(host, "Implement feature");
		host.notifications.length = 0;

		const warnInput: Record<string, unknown> = {
			tasks: [
				{ id: "s1", task: "magic", role: "wizard" },
				{ id: "s2", task: "search", role: "explore" },
			],
		};
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: warnInput }), undefined);
		const warnTasks = warnInput.tasks as Record<string, unknown>[];
		assert.equal(warnTasks[1]?.provider, "opencode-go");
		assert.equal(warnTasks[1]?.model, "deepseek-v4.1-flash");
		assert.equal(warnTasks[1]?.thinking, "medium");
		assert.deepEqual(warnTasks[1]?.tools, ["read", "grep", "find", "ls", "bash"]);
		assert.ok(host.notifications.some((n) => n.type === "warning" && /wizard/.test(n.message)));

		await host.runCommand("delegation", "off");
		await runPrompt(host, "Implement feature");
		const offInput: Record<string, unknown> = {
			tasks: [
				{ id: "s1", task: "search", role: "explore" },
				{ id: "s2", task: "magic", role: "wizard" },
			],
		};
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: offInput }), undefined);
		const offTasks = offInput.tasks as Record<string, unknown>[];
		assert.equal(offTasks[0]?.provider, "opencode-go");
		assert.equal(offTasks[0]?.model, "deepseek-v4.1-flash");
	});
});

test("Ticket 02 (RB-3): handoff: 'fork' is gated in enforce mode unless !direct or warn/off, while standalone and lineage remain allowed", async () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;
	const enforceState = createDelegationState();
	resetTurnState(enforceState, classifyTurn("Implement feature", cfg));

	// Single call with handoff: "fork" denied in enforce mode
	const singleFork = evaluateSubagentCall(enforceState, cfg, {
		role: "explore",
		task: "find files",
		handoff: "fork",
	});
	assert.equal(singleFork.allowed, false);
	assert.equal(singleFork.patches.length, 0);
	assert.match(singleFork.reason ?? "", /cold-cache|transcript/i);
	assert.match(singleFork.reason ?? "", /standalone/i);
	assert.match(singleFork.reason ?? "", /lineage/i);
	assert.match(singleFork.reason ?? "", /!direct/);

	// tasks[] entry with handoff: "fork" denied in enforce mode
	const fanoutFork = evaluateSubagentCall(enforceState, cfg, {
		tasks: [
			{ role: "explore", task: "search", handoff: "standalone" },
			{ role: "coder", task: "edit", handoff: "fork" },
		],
	});
	assert.equal(fanoutFork.allowed, false);
	assert.equal(fanoutFork.patches.length, 0);
	assert.match(fanoutFork.reason ?? "", /standalone/i);
	assert.match(fanoutFork.reason ?? "", /!direct/);

	// standalone, lineage, and omitted handoff remain allowed in enforce mode
	for (const handoff of [undefined, "standalone", "lineage"] as const) {
		const res = evaluateSubagentCall(enforceState, cfg, {
			role: "explore",
			task: "search",
			...(handoff !== undefined ? { handoff } : {}),
		});
		assert.equal(res.allowed, true, `expected handoff=${String(handoff)} to be allowed in enforce mode`);
		assert.equal(res.patches.length, 1);
	}

	// !direct allows handoff: "fork"
	const directState = createDelegationState();
	resetTurnState(directState, classifyTurn("!direct fork a worker", cfg));
	const directFork = evaluateSubagentCall(directState, cfg, {
		role: "explore",
		task: "search",
		handoff: "fork",
	});
	assert.equal(directFork.allowed, true);
	assert.equal(directFork.patches.length, 1);

	// warn and off modes allow handoff: "fork"
	for (const mode of ["warn", "off"] as const) {
		const modeCfg = { ...cfg, mode };
		const modeState = createDelegationState();
		resetTurnState(modeState, classifyTurn("Implement feature", modeCfg));
		const modeFork = evaluateSubagentCall(modeState, modeCfg, {
			role: "explore",
			task: "search",
			handoff: "fork",
		});
		assert.equal(modeFork.allowed, true);
		assert.equal(modeFork.patches.length, 1);
	}

	// Runtime integration check
	await withTempDir(async (cwd) => {
		const host = await startOrchestrator(cwd);
		await runPrompt(host, "Implement feature");

		const blocked = (await host.fire("tool_call", {
			toolName: "subagent",
			input: { role: "explore", task: "search", handoff: "fork" },
		})) as { block?: boolean; reason?: string } | undefined;
		assert.equal(blocked?.block, true);
		assert.match(blocked?.reason ?? "", /standalone/i);

		const allowedLineage: Record<string, unknown> = { role: "explore", task: "search", handoff: "lineage" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: allowedLineage }), undefined);
		assert.equal(allowedLineage.provider, "opencode-go");

		await runPrompt(host, "!direct fork worker");
		const allowedDirect: Record<string, unknown> = { role: "explore", task: "search", handoff: "fork" };
		assert.equal(await host.fire("tool_call", { toolName: "subagent", input: allowedDirect }), undefined);
		assert.equal(allowedDirect.provider, "opencode-go");
	});
});

test("Ticket 06 (RB-4): formatDelegationSection is cache-stable per config and formatTurnDirective renders distinct per-mode directives across all 6 turn modes", () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;
	const modePrompts: Record<TurnMode, string> = {
		security: "Audit auth flow for XSS and SQL injection vulnerabilities",
		review: "Review the PR diff on this branch",
		debug: "Debug why the checkout test fails with a stack trace",
		implement: "Implement role-based routing in the orchestrator",
		"quick-fix": "Quick fix: fix typo in the header comment",
		qa: "How does the delegation runtime work?",
	};

	const renderedSections = new Set<string>();
	const modeDirectives = new Set<string>();

	for (const [expectedMode, prompt] of Object.entries(modePrompts) as [TurnMode, string][]) {
		const state = createDelegationState();
		resetTurnState(state, classifyTurn(prompt, cfg));
		assert.equal(state.turnMode, expectedMode);

		const section = formatDelegationSection(cfg);
		renderedSections.add(section);

		// Full Pragmatic Orchestrator persona & role split
		assert.match(section, /Pragmatic Orchestrator/i);
		assert.match(section, /Understand intent/i);
		assert.match(section, /Handle directly/i);
		assert.match(section, /Delegate by default/i);
		assert.match(section, /explore/i);
		assert.match(section, /research/i);
		assert.match(section, /coder/i);
		assert.match(section, /reviewer/i);
		assert.match(section, /security-reviewer/i);

		// Delegation rules + coder brief scoping & output-bounding guidance
		assert.match(section, /Always pass `role`/i);
		assert.match(section, /self-contained briefs/i);
		assert.match(section, /<30 turns/);
		assert.match(section, /--test-reporter=dot/);
		assert.match(section, /grep -n/);
		assert.match(section, /codemode/);
		assert.match(section, /Parallelize/i);
		assert.match(section, /Steer/i);
		assert.match(section, /Verify before claiming done/i);
		assert.match(section, /Skill override:.*enforce.*subagent/);

		// Per-mode directive is rendered by formatTurnDirective (not in the cached section)
		assert.doesNotMatch(section, /^Mode:/m);
		const expectedBudget = cfg.discoveryBudgets[expectedMode];
		const directive = formatTurnDirective(state, cfg);
		assert.ok(
			directive.startsWith(`Mode: ${expectedMode} (direct discovery budget: ${expectedBudget}).`),
			`expected per-mode directive line for mode "${expectedMode}"`,
		);
		modeDirectives.add(directive);

		if (expectedMode === "security") {
			assert.match(directive, /security-reviewer/);
		} else if (expectedMode === "review") {
			assert.match(directive, /reviewer/);
			assert.match(directive, /explore/);
		} else if (expectedMode === "debug") {
			assert.match(directive, /explore/);
			assert.match(directive, /coder/);
		} else if (expectedMode === "implement") {
			assert.match(directive, /explore/);
			assert.match(directive, /coder/);
		} else if (expectedMode === "quick-fix") {
			assert.match(directive, /surgical/i);
			assert.match(directive, /coder/);
		} else if (expectedMode === "qa") {
			assert.match(directive, /small lookups/i);
			assert.match(directive, /explore/);
		}
	}

	assert.equal(modeDirectives.size, 6, "all 6 turn modes must render distinct directive sentences");
	assert.equal(renderedSections.size, 1, "formatDelegationSection must be byte-identical across all turn modes");

	// Also verify invariance across differing discoveryBudget and directBypass values
	const stateA = createDelegationState();
	stateA.turnMode = "implement";
	stateA.discoveryBudget = 4;
	stateA.directBypass = false;

	const stateB = createDelegationState();
	stateB.turnMode = "security";
	stateB.discoveryBudget = 99;
	stateB.directBypass = true;

	assert.equal(formatDelegationSection(cfg), formatDelegationSection(cfg));
	assert.doesNotMatch(formatDelegationSection(cfg), /!direct active/);
	assert.match(formatTurnDirective(stateB, cfg), /^Mode: security \(direct discovery budget: 99\)\./);
	assert.match(formatTurnDirective(stateB, cfg), /!direct active for this turn/);
	assert.doesNotMatch(formatTurnDirective(stateA, cfg), /!direct active/);
});

// --- Ticket #07: main-model recordMainModelReview & unconditional post-review dirty reset ---

test("Ticket 07 (RB-6): recordMainModelReview validates inputs, enforces inspection precondition, and applies verdict rules", () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;
	assert.equal(RECORD_REVIEW_TOOL, "orchestrator_record_review");
	assert.deepEqual(MAIN_REVIEW_VERDICTS, ["pass", "accepted_with_notes", "fail"]);

	const state = createDelegationState();
	recordFileMutation(state, cfg, "src/a.ts", 30, 100);
	recordFileMutation(state, cfg, "src/b.ts", 25, 110);
	assert.equal(state.reviewRequired, true);
	assert.equal(state.reviewVerified, false);

	// Validation errors
	assert.equal(recordMainModelReview(state, null, 120).ok, false);
	assert.equal(recordMainModelReview(state, { verdict: "unknown", scope: "a", summary: "b" }, 120).ok, false);
	assert.equal(recordMainModelReview(state, { verdict: "pass", scope: "   ", summary: "clean" }, 120).ok, false);
	assert.equal(recordMainModelReview(state, { verdict: "pass", scope: "src/", summary: "  " }, 120).ok, false);
	assert.equal(
		recordMainModelReview(state, { verdict: "pass", scope: "src/", summary: "clean", inspectedPaths: [""] }, 120).ok,
		false,
	);

	// Missing inspection (lastReviewInspectionAt === 0) rejected
	const noInspect = recordMainModelReview(state, { verdict: "pass", scope: "src/a.ts", summary: "clean" }, 120);
	assert.equal(noInspect.ok, false);
	assert.match(noInspect.error ?? "", /inspect|git diff|read/i);
	assert.equal(state.reviewVerified, false);

	// Stale inspection (lastReviewInspectionAt < lastReviewEditAt) rejected
	recordReviewInspection(state, 105);
	const staleInspect = recordMainModelReview(state, { verdict: "pass", scope: "src/a.ts", summary: "clean" }, 120);
	assert.equal(staleInspect.ok, false);
	assert.equal(state.reviewVerified, false);

	// Fresh inspection + "fail" leaves reviewVerified = false and records lastMainReview
	recordReviewInspection(state, 115);
	const failRes = recordMainModelReview(
		state,
		{ verdict: "fail", scope: "src/a.ts, src/b.ts", summary: "Bug in b.ts", inspectedPaths: ["src/a.ts"] },
		125,
	);
	assert.equal(failRes.ok, true);
	assert.equal(state.reviewVerified, false);
	assert.equal(state.lastMainReview?.verdict, "fail");
	assert.equal(state.lastMainReview?.recordedAt, 125);

	// Fresh inspection + "pass" sets reviewVerified = true
	const passRes = recordMainModelReview(
		state,
		{ verdict: "pass", scope: "src/a.ts, src/b.ts", summary: "Clean", inspectedPaths: ["src/a.ts", "src/b.ts"] },
		130,
	);
	assert.equal(passRes.ok, true);
	assert.equal(state.reviewVerified, true);
	assert.equal(state.lastMainReview?.verdict, "pass");
	assert.deepEqual(state.lastMainReview?.inspectedPaths, ["src/a.ts", "src/b.ts"]);

	// "accepted_with_notes" also sets reviewVerified = true
	state.reviewVerified = false;
	const notesRes = recordMainModelReview(
		state,
		{ verdict: "accepted_with_notes", scope: "src/", summary: "Accepted with minor nit" },
		135,
	);
	assert.equal(notesRes.ok, true);
	assert.equal(state.reviewVerified, true);
	assert.equal(state.lastMainReview?.verdict, "accepted_with_notes");
});

test("Ticket 07 (RB-6): unconditional post-review dirty reset clears reviewVerified on tiny review-eligible edits while ignoring .md edits", () => {
	const cfg = DEFAULT_DELEGATION_CONFIG;

	assert.equal(isReviewFile("src/a.ts", cfg), true);
	assert.equal(isReviewFile("package.json", cfg), true);
	assert.equal(isReviewFile("README.md", cfg), false);

	// Small single edit when reviewRequired was false must NOT arm reviewRequired
	const smallState = createDelegationState();
	recordFileMutation(smallState, cfg, "src/small.ts", 1, 100);
	assert.equal(smallState.reviewRequired, false);
	assert.equal(smallState.reviewVerified, false);
	assert.equal(smallState.lastReviewEditAt, 100);

	// After reviewRequired = true & reviewVerified = true, a 1-file 1-line edit resets reviewVerified
	const state = createDelegationState();
	recordFileMutation(state, cfg, "src/a.ts", 30, 100);
	recordFileMutation(state, cfg, "src/b.ts", 30, 110);
	recordReviewInspection(state, 120);
	assert.equal(recordMainModelReview(state, { verdict: "pass", scope: "a+b", summary: "ok" }, 125).ok, true);
	assert.equal(state.reviewRequired, true);
	assert.equal(state.reviewVerified, true);

	// Doc-only .md edit does NOT clear reviewVerified
	recordFileMutation(state, cfg, "README.md", 5, 130);
	assert.equal(state.reviewVerified, true);
	assert.equal(state.lastReviewEditAt, 110);

	// 1-file, 1-line edit to a review-eligible file clears reviewVerified unconditionally & keeps reviewRequired = true
	recordFileMutation(state, cfg, "src/c.ts", 1, 140);
	assert.equal(state.reviewRequired, true);
	assert.equal(state.reviewVerified, false);
	assert.equal(state.lastReviewEditAt, 140);
	assert.deepEqual(evaluateCompletionGate(state, cfg).pending, ["tests", "code-review"]);

	// Even when dirty counters are below threshold while reviewRequired was already true,
	// a 1-file, 1-line review-eligible edit unconditionally clears reviewVerified.
	const belowThresholdState = createDelegationState();
	belowThresholdState.reviewRequired = true;
	belowThresholdState.reviewVerified = true;
	belowThresholdState.lastReviewEditAt = 100;
	recordFileMutation(belowThresholdState, cfg, "src/tiny.ts", 1, 200);
	assert.equal(belowThresholdState.reviewRequired, true);
	assert.equal(belowThresholdState.reviewVerified, false);
	assert.equal(belowThresholdState.lastReviewEditAt, 200);
});

test("Ticket 07 (RB-6): isReviewInspectionBashCommand accepts diff/file git inspection and rejects non-inspection commands", () => {
	for (const cmd of [
		"git diff",
		"git diff --stat",
		"git --no-pager -C /repo show HEAD",
		"git status --porcelain",
		"git log -p -n 2 | head -n 40",
		"gh pr diff 12",
	]) {
		assert.equal(isReviewInspectionBashCommand(cmd), true, `expected inspection command: ${cmd}`);
	}

	for (const cmd of [
		"ls -la",
		"wc -l src/a.ts",
		"git branch -a",
		"git rev-parse HEAD",
		"git fetch origin",
		"node --test",
		"git diff && rm -rf /",
		"git diff --output=/tmp/x",
	]) {
		assert.equal(isReviewInspectionBashCommand(cmd), false, `expected non-inspection command: ${cmd}`);
	}
});

// --- Read-only bash block explanation & prompt guidance --------------------

test("explainReadOnlyBashBlock names compound/subshell/redirect constructs and routes read-only commands to explore/split", () => {
	const compound = explainReadOnlyBashBlock("ls -la && (ls -la docs 2>/dev/null || true)");
	assert.match(compound, /&&/);
	assert.match(compound, /subshell/i);
	assert.match(compound, /redirect/i);
	assert.match(compound, /\|\|/);
	assert.match(compound, /split/i);
	assert.match(compound, /explore/);
	assert.doesNotMatch(compound, /role:\s*'coder'/);

	const semi = explainReadOnlyBashBlock("git status; wc -l README.md");
	assert.match(semi, /;/);
	assert.match(semi, /split/i);
	assert.match(semi, /explore/);

	const redirect = explainReadOnlyBashBlock("git diff > /tmp/diff.patch");
	assert.match(redirect, /redirect/i);
	assert.match(redirect, />/);
	assert.match(redirect, /explore/);

	const cmdSubst = explainReadOnlyBashBlock('git log "$(whoami)"');
	assert.match(cmdSubst, /\$\(\.\.\.\)/);
	assert.match(cmdSubst, /explore/);

	const backtick = explainReadOnlyBashBlock("ls `pwd`");
	assert.match(backtick, /backtick/i);
	assert.match(backtick, /explore/);

	const newline = explainReadOnlyBashBlock("ls -la\nwc -l a.ts");
	assert.match(newline, /newline/i);
	assert.match(newline, /explore/);

	const ghCompound = explainReadOnlyBashBlock("gh pr view 55 && gh pr diff 55");
	assert.match(ghCompound, /&&/);
	assert.match(ghCompound, /explore/);
});

test("explainReadOnlyBashBlock names unsupported pipe sinks and suggests filtering/explore rather than coder", () => {
	const gitLsFilesPipe = explainReadOnlyBashBlock("git ls-files | grep -iE 'pe[-_]?hc'");
	assert.match(gitLsFilesPipe, /\| grep/);
	assert.match(gitLsFilesPipe, /head.*tail.*wc.*cat/i);
	assert.match(gitLsFilesPipe, /codemode|filter/i);
	assert.match(gitLsFilesPipe, /explore/);
	assert.doesNotMatch(gitLsFilesPipe, /role:\s*'coder'/);

	const gitLogPipe = explainReadOnlyBashBlock("git log -n 10 | grep foo");
	assert.match(gitLogPipe, /\| grep/);
	assert.match(gitLogPipe, /head.*tail.*wc.*cat/i);
	assert.match(gitLogPipe, /without the pipe|filter|split/i);
	assert.match(gitLogPipe, /explore/);
	assert.doesNotMatch(gitLogPipe, /role:\s*'coder'/);

	const multiBadPipe = explainReadOnlyBashBlock("ls -la | sort | awk '{print $1}'");
	assert.match(multiBadPipe, /\| sort/);
	assert.match(multiBadPipe, /\| awk/);
	assert.match(multiBadPipe, /explore/);
});

test("explainReadOnlyBashBlock routes read-only search/inspection commands to direct tools/explore and mutating/test commands to coder", () => {
	for (const cmd of [
		"git ls-files",
		"git --no-pager -C /repo ls-files '*.ts'",
		"git ls-files | head -n 20",
		"grep -rn foo src/",
		"rg -n foo src/",
		"find . -name '*.ts'",
		"cat package.json",
		"head -n 20 package.json",
		"tail -n 20 package.json",
	]) {
		const msg = explainReadOnlyBashBlock(cmd);
		assert.match(msg, /read|grep|find|ls/i, `expected tool hint for "${cmd}"`);
		assert.match(msg, /explore/, `expected explore suggestion for "${cmd}"`);
		assert.doesNotMatch(msg, /role:\s*'coder'/, `must not misroute "${cmd}" to coder`);
	}

	for (const cmd of [
		"npm test",
		"pytest",
		"git push",
		"git push origin dev",
		"rm -rf /tmp/scratch",
		"node --test",
		"git branch -D feature",
		"git diff --output=/tmp/out.diff",
		"find . -name '*.tmp' -delete",
		"cat a.txt > b.txt",
	]) {
		const msg = explainReadOnlyBashBlock(cmd);
		assert.match(msg, /coder/, `expected coder routing for "${cmd}"`);
	}
});

test("isSoftReadOnlyBashBlock marks verifiably read-only bash blocks soft and everything else hard", () => {
	// Soft: the whole pipeline's worst-case effect is a read, and the leading
	// command is a pure reader (grep/cat/head/tail/wc/nl — no flag in any
	// common implementation writes a file or executes a command), `git
	// ls-files`, or an allowlisted first stage piped only to
	// `head|tail|wc|cat`. Deny-by-default: search tools with any exec/write
	// capability (rg --pre, fd -x/-X/--exec, find -delete/-fprint*/-exec*,
	// tree -o, ag/ack --pager, less/more) never take the soft path.
	const soft = [
		'grep -ril "FDE" /workspace --include="*.md"',
		"grep -rn foo src/",
		"cat package.json",
		"cat CHANGELOG.md | head -5",
		"head -n 20 package.json",
		"tail -n 20 package.json",
		"wc -l package.json",
		"nl skills/commit/SKILL.md",
		"git ls-files",
		"git --no-pager -C /repo ls-files '*.ts'",
		"git ls-files | head -n 20",
	];
	for (const cmd of soft) {
		assert.equal(isSoftReadOnlyBashBlock(cmd), true, `expected soft: ${cmd}`);
	}

	// Hard: mutating commands, disallowed constructs, unclosed quotes, empty
	// pipe stages, bad pipe sinks (the sink itself may mutate), anything the
	// classifier routes to coder, and search tools with exec/write flags —
	// these always deny on the first offense (security audit of 8815341:
	// fd -x/--exec and rg --pre execute, find -fprint0/tree -o/less -o write).
	const hard = [
		"",
		"npm test",
		"gh pr edit 21 --base dev",
		"gh repo delete owner/repo",
		"git checkout -b feat",
		"git push origin dev",
		"rm -rf /tmp/scratch",
		"ls -la && (ls docs || true)",
		"git status; echo hi",
		"git status || true",
		"git diff > out.txt",
		"cat a.txt > b.txt",
		'git log "$(whoami)"',
		"git log `whoami`",
		"git log 'unterminated",
		"ls @(npm test)",
		"ls -la | sort",
		"git log -n 10 | grep foo",
		"git ls-files | xargs rm",
		"grep -rn foo src/ | xargs rm",
		"find . -name '*.tmp' -delete",
		"grep -rn foo src/ 2>/dev/null",
		"fd -x rm",
		"fd --exec rm -rf",
		"fd -X rm -rf",
		"rg --pre rm foo a.txt",
		'rg --p"re" touch README.md',
		"find . -fprint0 /tmp/x",
		"tree -o /tmp/x",
		"less -o /tmp/x",
		"ag --pager touch /tmp/x",
		"ack --pager touch /tmp/x",
	];
	for (const cmd of hard) {
		assert.equal(isSoftReadOnlyBashBlock(cmd), false, `expected hard: ${cmd}`);
	}
});

test("explainWorkerReadOnlyBashBlock states what was rejected and names the fix: single simple commands, allowed pipes, split or read/grep/find", () => {
	const compound = explainWorkerReadOnlyBashBlock("ls -la && wc -l README.md", "explore");
	assert.match(compound, /explore/);
	assert.match(compound, /single simple commands only/i);
	assert.match(compound, /&&/);
	assert.match(compound, /\|\|/);
	assert.match(compound, /;/);
	assert.match(compound, /subshells?/i);
	assert.match(compound, /redirects?/i);
	assert.match(compound, /\| head\|tail\|wc\|cat/);
	assert.match(compound, /split/i);
	assert.match(compound, /read`\/`grep`\/`find/i);

	const research = explainWorkerReadOnlyBashBlock("git ls-files | grep x", "research");
	assert.match(research, /research/);
	assert.match(research, /\| grep/);
	assert.match(research, /\| head\|tail\|wc\|cat/);
	assert.match(research, /split/i);
	assert.doesNotMatch(research, /\bexplore\b/);

	const defaultRole = explainWorkerReadOnlyBashBlock("cat a > b");
	assert.match(defaultRole, /explore/);
	assert.match(defaultRole, /redirect/i);
});

test("formatDelegationSection states the single-command, no-chaining, and pipe-sink restriction concisely", () => {
	const section = formatDelegationSection(DEFAULT_DELEGATION_CONFIG);
	assert.match(section, /gh auth status\|pr\|run\|issue\|release\|repo view/);
	assert.match(section, /single simple commands only/i);
	assert.match(section, /&&/);
	assert.match(section, /\|\|/);
	assert.match(section, /subshells/i);
	assert.match(section, /redirects/i);
	assert.match(section, /\| head\|tail\|wc\|cat/);
	assert.match(section, /explore/);
	assert.match(section, /asking the user to choose/i);
	assert.match(section, /numbered options last/i);
});

test("formatDelegationSection separates worktrees from orchestrator_reserve and includes wait/codemode/edit-retry guidance", () => {
	const section = formatDelegationSection(DEFAULT_DELEGATION_CONFIG);
	assert.match(section, /worktree/i);
	assert.match(section, /orchestrator_workspace|orchestrator_reserve/);
	assert.match(section, /cross-session/i);
	assert.match(section, /timeoutMs/);
	assert.match(section, /600_000|600000/);
	assert.match(section, /JSON\.stringify/);
	assert.match(section, /read.*before retrying|read the target/i);
});

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

// --- Coder dispatch floors & finalize hatch ---------------------------------

const DEFAULT_FINALIZE_HATCH =
	" If you approach your turn ceiling, stop exploring and emit your final report with honest statuses now.";

function freshEnforceState(): ReturnType<typeof createDelegationState> {
	const state = createDelegationState();
	resetTurnState(state, classifyTurn("Implement the feature", DEFAULT_DELEGATION_CONFIG));
	return state;
}

test("evaluateSubagentCall: coder entry with no maxTurns gets the 60 floor and the finalize hatch", () => {
	const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
		role: "coder",
		task: "build it",
	});
	assert.equal(res.allowed, true);
	assert.equal(res.patches.length, 1);
	assert.equal(res.patches[0]?.maxTurns, 60);
	assert.equal(res.patches[0]?.taskSuffix, DEFAULT_FINALIZE_HATCH);

	// Applying the patch raises maxTurns and appends the hatch exactly once,
	// even when the same patch set is applied twice (idempotent).
	applySubagentPatches(res.patches);
	applySubagentPatches(res.patches);
	const entry = res.patches[0]?.target as Record<string, unknown>;
	assert.equal(entry.maxTurns, 60);
	assert.equal(typeof entry.task, "string");
	assert.equal(String(entry.task).split(DEFAULT_FINALIZE_HATCH).length - 1, 1);
});

test("evaluateSubagentCall: coder maxTurns above the floor is kept (patch only raises)", () => {
	const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
		role: "coder",
		task: "build it",
		maxTurns: 80,
	});
	assert.equal(res.allowed, true);
	assert.equal(res.patches[0]?.maxTurns, undefined, "no patch when the entry already exceeds the floor");
	applySubagentPatches(res.patches);
	assert.equal((res.patches[0]?.target as Record<string, unknown>).maxTurns, 80);
});

test("evaluateSubagentCall: coder maxTurns below the floor is raised to the floor", () => {
	const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
		role: "coder",
		task: "build it",
		maxTurns: 30,
	});
	assert.equal(res.allowed, true);
	assert.equal(res.patches[0]?.maxTurns, 60);
	applySubagentPatches(res.patches);
	assert.equal((res.patches[0]?.target as Record<string, unknown>).maxTurns, 60);
});

test("evaluateSubagentCall: non-coder roles get no maxTurns patch and no finalize hatch", () => {
	for (const role of ["explore", "research", "reviewer", "security-reviewer"]) {
		const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
			role,
			task: "look around",
		});
		assert.equal(res.allowed, true, `role ${role} should be allowed`);
		const patch = res.patches[0];
		assert.ok(patch, `role ${role} should produce a patch`);
		assert.equal(patch.maxTurns, undefined, `role ${role} must not get a maxTurns patch`);
		assert.equal(patch.taskSuffix, undefined, `role ${role} must not get a taskSuffix`);
	}
});

test("evaluateSubagentCall: finalize hatch is not appended when the task already carries it", () => {
	const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
		role: "coder",
		task: `build it.${DEFAULT_FINALIZE_HATCH}`,
	});
	assert.equal(res.allowed, true);
	assert.equal(res.patches[0]?.taskSuffix, DEFAULT_FINALIZE_HATCH);
	applySubagentPatches(res.patches);
	const entry = res.patches[0]?.target as Record<string, unknown>;
	assert.equal(String(entry.task).split(DEFAULT_FINALIZE_HATCH).length - 1, 1, "hatch appended at most once");
});

test("evaluateSubagentCall: fan-out patches every coder task entry", () => {
	const res = evaluateSubagentCall(freshEnforceState(), DEFAULT_DELEGATION_CONFIG, {
		tasks: [
			{ id: "s1", task: "a", role: "coder" },
			{ id: "s2", task: "b", role: "coder" },
		],
	});
	assert.equal(res.allowed, true);
	assert.equal(res.patches.length, 2);
	for (const patch of res.patches) {
		assert.equal(patch.maxTurns, 60);
		assert.equal(patch.taskSuffix, DEFAULT_FINALIZE_HATCH);
	}
	applySubagentPatches(res.patches);
	for (const patch of res.patches) {
		const entry = patch.target as Record<string, unknown>;
		assert.equal(entry.maxTurns, 60);
		assert.equal(String(entry.task).split(DEFAULT_FINALIZE_HATCH).length - 1, 1);
	}
});

test("readDelegationConfig: coderMaxTurnsFloor and finalizeHatch have defaults and merge without unknown-key warnings", async () => {
	await withTempDir(async (root) => {
		const agentDir = path.join(root, "agent");
		const projectDir = path.join(root, "project");
		await mkdir(agentDir, { recursive: true });
		await mkdir(path.join(projectDir, ".pi"), { recursive: true });

		const baseline = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(baseline.warnings.length, 0);
		assert.equal(baseline.config.coderMaxTurnsFloor, 60);
		assert.equal(baseline.config.finalizeHatch, DEFAULT_FINALIZE_HATCH);

		await writeFile(
			path.join(agentDir, DELEGATION_CONFIG_BASENAME),
			JSON.stringify({ coderMaxTurnsFloor: 90, finalizeHatch: " Wrap up now." }),
		);
		const withGlobal = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.equal(withGlobal.warnings.length, 0, "the new keys must be recognized, not warned as unknown");
		assert.equal(withGlobal.config.coderMaxTurnsFloor, 90);
		assert.equal(withGlobal.config.finalizeHatch, " Wrap up now.");

		// Empty finalizeHatch disables the hatch; an invalid floor warns and keeps the default.
		await writeFile(
			path.join(agentDir, DELEGATION_CONFIG_BASENAME),
			JSON.stringify({ coderMaxTurnsFloor: 0, finalizeHatch: "" }),
		);
		const invalid = readDelegationConfig(projectDir, { trusted: true, agentDir, env: {} });
		assert.match(invalid.warnings.join(" "), /coderMaxTurnsFloor/);
		assert.equal(invalid.config.coderMaxTurnsFloor, 60, "invalid floor keeps the default");
		assert.equal(invalid.config.finalizeHatch, "", "empty finalizeHatch disables the hatch");
	});
});

test("every delegation discoveryTool is enabled via +name in both settings files' defaultTools", () => {
	// "read" is a pi base tool exposed without a "+" entry, so it is accepted
	// (but not required) in defaultTools; only non-base tools must be registered.
	const baseTools = new Set(["read"]);
	for (const file of [".pi/settings.json", ".devcontainer/pi/settings.json"]) {
		const settings = JSON.parse(readFileSync(path.join(REPO_ROOT, file), "utf8")) as {
			defaultTools?: string[];
		};
		const enabled = new Set(settings.defaultTools ?? []);
		for (const tool of DEFAULT_DELEGATION_CONFIG.discoveryTools) {
			if (baseTools.has(tool)) continue;
			assert.ok(
				enabled.has(`+${tool}`),
				`${file}: defaultTools is missing "+${tool}" required by the delegation config's discoveryTools`,
			);
		}
	}
});
