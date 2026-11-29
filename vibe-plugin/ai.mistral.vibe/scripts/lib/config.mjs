// Shared config schema for the Vibe delegation core, mirroring pi's
// `.pi/orchestrator.json` keys (spec R4). Two files are read, later wins:
//
//   1. user    `~/.vibe/orchestrator.json`
//   2. project `<cwd>/.vibe/orchestrator.json`   (requires a trusted folder)
//
// Shape (all keys optional; defaults give pi parity — enforce by default):
//
//   {
//     "version": 1,
//     "delegation": {
//       "mode": "enforce" | "warn" | "off",   // default "enforce" when unconfigured
//       "directPrefix": "!direct",
//       "maxEditedFilesPerTurn": 1,
//       "maxEditLines": 20,
//       "steerUnlockThreshold": 2,
//       "softFirstOffense": true,           // first same-rule violation per turn warns (system_message) instead of denying; second hard-denies
//       "discoveryReclassifyRefill": false  // pi-only behavior (no discovery budgets on Vibe)
//     },
//     "block": { "waitForSubagents": false },  // pi parity key; Vibe has no subagent-run tracking
//     "verification": { "command": "npm test", "timeoutMs": 300000, "maxOutputBytes": 16000 },
//     "workspace": { "lockScope": "worktree" | "repo", "reserveOverride": false },
//     "reservations": { "src/**": "holder-id" },        // Vibe-only: glob → holder label
//     "loopBreaker": { "repeatLimit": 3, "window": 40, "maxBlocksPerTurn": 1 }  // Vibe-only
//   }
//
// `reservations` maps path globs to the holder id named when a foreign live
// session holds the claim; `workspace.reserveOverride: true` is the config
// escape hatch (pi's `override` action has no Vibe tool surface). A malformed
// file or value never throws: the default is used and a warning is recorded,
// exactly like pi's config reader.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_BASENAME = "orchestrator.json";
export const DELEGATION_MODES = ["enforce", "warn", "off"];

export const DEFAULT_CONFIG = Object.freeze({
	mode: "enforce",
	directPrefix: "!direct",
	maxEditedFilesPerTurn: 1,
	maxEditLines: 20,
	steerUnlockThreshold: 2,
	softFirstOffense: true,
	discoveryReclassifyRefill: false,
	block: Object.freeze({ waitForSubagents: false }),
	verification: null,
	lockScope: "worktree",
	reserveOverride: false,
	reservations: Object.freeze({}),
	loopBreaker: Object.freeze({ repeatLimit: 3, window: 40, maxBlocksPerTurn: 1 }),
});

const DEFAULT_VERIFICATION_TIMEOUT_MS = 300_000;
const MAX_VERIFICATION_TIMEOUT_MS = 3_600_000;
const DEFAULT_VERIFICATION_MAX_OUTPUT_BYTES = 16_000;
const MAX_VERIFICATION_MAX_OUTPUT_BYTES = 1_048_576;

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value, fallback, name, warnings) {
	if (value === undefined) return fallback;
	if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
		warnings.push(`${name} must be a positive integer; using ${fallback}`);
		return fallback;
	}
	return value;
}

function nonNegativeInt(value, fallback, name, warnings) {
	if (value === undefined) return fallback;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		warnings.push(`${name} must be a non-negative integer; using ${fallback}`);
		return fallback;
	}
	return value;
}

function booleanValue(value, fallback, name, warnings) {
	if (value === undefined) return fallback;
	if (typeof value !== "boolean") {
		warnings.push(`${name} must be a boolean; using ${fallback}`);
		return fallback;
	}
	return value;
}

function readLayer(filePath, warnings) {
	let text;
	try {
		text = readFileSync(filePath, "utf8");
	} catch (error) {
		if (error && error.code === "ENOENT") return undefined;
		warnings.push(`could not read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
	try {
		const parsed = JSON.parse(text);
		if (!isRecord(parsed)) {
			warnings.push(`${filePath}: expected a top-level JSON object; ignoring it`);
			return undefined;
		}
		return parsed;
	} catch (error) {
		warnings.push(`${filePath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
}

/**
 * Load and normalize the effective config for `cwd`. `home` is overridable so
 * tests can point the user layer at a fixture. Returns the normalized config
 * plus the list of files that were read and any warnings.
 */
export function loadConfig(cwd, options = {}) {
	const warnings = [];
	const home = options.home ?? process.env.HOME ?? homedir();
	const userPath = join(home, ".vibe", CONFIG_BASENAME);
	const projectPath = join(cwd, ".vibe", CONFIG_BASENAME);
	const sources = [];

	// Layered merge: start from defaults, apply user, then project (project wins).
	const merged = {};
	const applyLayer = (raw, label) => {
		if (!isRecord(raw)) return;
		for (const [key, value] of Object.entries(raw)) {
			if (value === undefined) continue;
			if (isRecord(value) && isRecord(merged[key])) Object.assign(merged[key], value);
			else merged[key] = value;
		}
		void label;
	};
	for (const [path, layer] of [
		[userPath, readLayer(userPath, warnings)],
		[projectPath, readLayer(projectPath, warnings)],
	]) {
		if (layer !== undefined) {
			sources.push(path);
			applyLayer(layer, path);
		}
	}

	const delegation = isRecord(merged.delegation) ? merged.delegation : {};
	let mode = DEFAULT_CONFIG.mode;
	if (delegation.mode !== undefined) {
		if (DELEGATION_MODES.includes(delegation.mode)) mode = delegation.mode;
		else warnings.push(`delegation.mode must be one of ${DELEGATION_MODES.join("|")}; using "${mode}"`);
	}
	let directPrefix = DEFAULT_CONFIG.directPrefix;
	if (delegation.directPrefix !== undefined) {
		if (typeof delegation.directPrefix === "string" && delegation.directPrefix.trim()) {
			directPrefix = delegation.directPrefix.trim();
		} else {
			warnings.push(`delegation.directPrefix must be a non-empty string; using "${directPrefix}"`);
		}
	}

	let verification = null;
	const rawVerification = merged.verification;
	if (rawVerification !== undefined && rawVerification !== null) {
		if (!isRecord(rawVerification)) {
			warnings.push("verification must be an object; no command is configured");
		} else if (typeof rawVerification.command !== "string" || !rawVerification.command.trim()) {
			warnings.push("verification.command must be a non-empty string; no command is configured");
		} else {
			const timeoutMs = positiveInt(
				rawVerification.timeoutMs,
				DEFAULT_VERIFICATION_TIMEOUT_MS,
				"verification.timeoutMs",
				warnings,
			);
			const maxOutputBytes = positiveInt(
				Math.min(rawVerification.maxOutputBytes ?? DEFAULT_VERIFICATION_MAX_OUTPUT_BYTES, MAX_VERIFICATION_MAX_OUTPUT_BYTES),
				DEFAULT_VERIFICATION_MAX_OUTPUT_BYTES,
				"verification.maxOutputBytes",
				warnings,
			);
			verification = {
				command: rawVerification.command.trim(),
				timeoutMs: Math.min(timeoutMs, MAX_VERIFICATION_TIMEOUT_MS),
				maxOutputBytes,
			};
		}
	}

	const workspace = isRecord(merged.workspace) ? merged.workspace : {};
	let lockScope = DEFAULT_CONFIG.lockScope;
	if (workspace.lockScope !== undefined) {
		if (workspace.lockScope === "worktree" || workspace.lockScope === "repo") lockScope = workspace.lockScope;
		else warnings.push(`workspace.lockScope must be "worktree" or "repo"; using "${lockScope}"`);
	}
	let reserveOverride = DEFAULT_CONFIG.reserveOverride;
	if (workspace.reserveOverride !== undefined) {
		if (typeof workspace.reserveOverride === "boolean") reserveOverride = workspace.reserveOverride;
		else warnings.push("workspace.reserveOverride must be a boolean; using false");
	}

	// Top-level `block` section, shared with pi's `.pi/orchestrator.json`; only
	// `waitForSubagents` is part of the shared schema (Vibe has no subagent-run
	// tracking, so the key is accepted for parity and inert here).
	let block = { waitForSubagents: DEFAULT_CONFIG.block.waitForSubagents };
	if (merged.block !== undefined) {
		if (!isRecord(merged.block)) {
			warnings.push("block must be an object; using defaults");
		} else {
			block = {
				waitForSubagents: booleanValue(
					merged.block.waitForSubagents,
					DEFAULT_CONFIG.block.waitForSubagents,
					"block.waitForSubagents",
					warnings,
				),
			};
		}
	}

	const reservations = {};
	if (merged.reservations !== undefined) {
		if (!isRecord(merged.reservations)) {
			warnings.push("reservations must be an object mapping path globs to a holder id; ignoring it");
		} else {
			for (const [glob, holder] of Object.entries(merged.reservations)) {
				if (typeof holder !== "string" || !holder.trim()) {
					warnings.push(`reservations["${glob}"] must be a non-empty holder id; skipping it`);
					continue;
				}
				reservations[glob] = holder.trim();
			}
		}
	}

	const loopBreakerRaw = isRecord(merged.loopBreaker) ? merged.loopBreaker : {};
	const loopBreaker = {
		// 0 disables the breaker, so it is a non-negative integer, not positive.
		repeatLimit: nonNegativeInt(
			loopBreakerRaw.repeatLimit,
			DEFAULT_CONFIG.loopBreaker.repeatLimit,
			"loopBreaker.repeatLimit",
			warnings,
		),
		window: positiveInt(loopBreakerRaw.window, DEFAULT_CONFIG.loopBreaker.window, "loopBreaker.window", warnings),
		maxBlocksPerTurn: nonNegativeInt(
			loopBreakerRaw.maxBlocksPerTurn,
			DEFAULT_CONFIG.loopBreaker.maxBlocksPerTurn,
			"loopBreaker.maxBlocksPerTurn",
			warnings,
		),
	};

	const config = {
		mode,
		directPrefix,
		maxEditedFilesPerTurn: positiveInt(
			delegation.maxEditedFilesPerTurn,
			DEFAULT_CONFIG.maxEditedFilesPerTurn,
			"delegation.maxEditedFilesPerTurn",
			warnings,
		),
		maxEditLines: positiveInt(delegation.maxEditLines, DEFAULT_CONFIG.maxEditLines, "delegation.maxEditLines", warnings),
		steerUnlockThreshold: positiveInt(
			delegation.steerUnlockThreshold,
			DEFAULT_CONFIG.steerUnlockThreshold,
			"delegation.steerUnlockThreshold",
			warnings,
		),
		softFirstOffense: booleanValue(
			delegation.softFirstOffense,
			DEFAULT_CONFIG.softFirstOffense,
			"delegation.softFirstOffense",
			warnings,
		),
		discoveryReclassifyRefill: booleanValue(
			delegation.discoveryReclassifyRefill,
			DEFAULT_CONFIG.discoveryReclassifyRefill,
			"delegation.discoveryReclassifyRefill",
			warnings,
		),
		block,
		verification,
		lockScope,
		reserveOverride,
		reservations,
		loopBreaker,
	};
	return { config, warnings, sources: { user: userPath, project: projectPath, read: sources } };
}
