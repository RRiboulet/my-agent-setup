// Shared fixtures for the hook test suites. Every suite spawns the hook
// scripts exactly the way Vibe's hook runner does: JSON event payload on
// stdin, decision JSON (or silence = allow) on stdout, always exit 0. Each
// scenario gets a scratch project (optionally a git repo) with its own
// .vibe/orchestrator.json, its own PLUGIN_DATA dir and its own fake HOME, so
// user-level and project-level config layers can be exercised independently.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPTS = path.resolve(HERE, "..", "ai.mistral.vibe", "scripts");
export const script = (name) => path.join(SCRIPTS, name);

const scratchRoots = [];
process.on("exit", () => {
	for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/**
 * A scratch environment: `<root>/project` (the session cwd, optionally a git
 * repo), `<root>/home` (fake HOME for the user config layer), `<root>/data`
 * (PLUGIN_DATA). `config` is written to the project .vibe/orchestrator.json,
 * `userConfig` to the user one.
 */
export function fixture(label, { config = {}, userConfig = null, git = false } = {}) {
	const root = mkdtempSync(path.join(os.tmpdir(), `mav-${label}-`));
	scratchRoots.push(root);
	const cwd = path.join(root, "project");
	const home = path.join(root, "home");
	const data = path.join(root, "data");
	mkdirSync(path.join(cwd, ".vibe"), { recursive: true });
	mkdirSync(home, { recursive: true });
	mkdirSync(data, { recursive: true });
	writeFileSync(path.join(cwd, ".vibe", "orchestrator.json"), JSON.stringify(config, null, 2));
	if (userConfig !== null) {
		mkdirSync(path.join(home, ".vibe"), { recursive: true });
		writeFileSync(path.join(home, ".vibe", "orchestrator.json"), JSON.stringify(userConfig, null, 2));
	}
	if (git) {
		const result = spawnSync("git", ["init", "-q"], { cwd, encoding: "utf8" });
		if (result.status !== 0) throw new Error(`git init failed: ${result.stderr}`);
	}
	return { root, cwd, home, data };
}

/** Run a hook script with a payload; returns { status, stdout, stderr, json }. */
export function runHook(scriptPath, payload, env = {}, cwd = undefined) {
	const result = spawnSync(process.execPath, [scriptPath], {
		input: typeof payload === "string" ? payload : JSON.stringify(payload),
		encoding: "utf8",
		timeout: 120_000,
		cwd: cwd ?? env.__cwd,
		env: {
			...process.env,
			PLUGIN_DATA: env.PLUGIN_DATA ?? "",
			HOME: env.HOME ?? process.env.HOME,
			...(env.MAV_LOCK_TTL_MS ? { MAV_LOCK_TTL_MS: env.MAV_LOCK_TTL_MS } : {}),
		},
	});
	return {
		status: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
		json: (() => {
			try {
				return JSON.parse(result.stdout);
			} catch {
				return null;
			}
		})(),
	};
}

/**
 * Run a hook against a fixture. `payload` is merged over the standard envelope
 * (hook_event_name pre_tool, session sess-main, turn-1, cwd = fixture project);
 * the 4th argument's keys merge into the payload too, except `env`, which is
 * passed as extra environment (e.g. { env: { MAV_LOCK_TTL_MS: "1" } }).
 */
export function hook(fx, scriptName, payload, extra = {}) {
	const { env: extraEnv = {}, ...overrides } = extra;
	const merged = {
		hook_event_name: "pre_tool",
		session_id: "sess-main",
		parent_session_id: null,
		turn_id: "turn-1",
		cwd: fx.cwd,
		...payload,
		...overrides,
	};
	const result = runHook(script(scriptName), merged, {
		PLUGIN_DATA: fx.data,
		HOME: fx.home,
		__cwd: fx.cwd,
		...extraEnv,
	});
	if (result.status !== 0) throw new Error(`${scriptName} exited ${result.status}: ${result.stderr}`);
	if (result.stderr) throw new Error(`${scriptName} wrote stderr: ${result.stderr}`);
	return result;
}

/** Assert the hook denied with a reason matching `pattern`. */
export function denied(result, pattern) {
	if (!result.json || result.json.decision !== "deny") {
		throw new Error(`expected a deny decision, got stdout: ${JSON.stringify(result.stdout)}`);
	}
	if (pattern && !pattern.test(result.json.reason)) {
		throw new Error(`deny reason does not match ${pattern}: ${result.json.reason}`);
	}
	return result.json.reason;
}

/** Assert the hook allowed (silence). */
export function allowed(result) {
	if (result.stdout !== "") throw new Error(`expected silence (allow), got: ${result.stdout}`);
}

export const ENFORCE = { delegation: { mode: "enforce" } };
export const WARN = { delegation: { mode: "warn" } };
export const OFF = { delegation: { mode: "off" } };
