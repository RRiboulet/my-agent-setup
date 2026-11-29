#!/usr/bin/env node
// delegation-reserve-lock: pre_tool on write_file/edit (R8). Refuses a write
// to a path reserved by another live session, naming the holder. The config's
// `reservations` block maps path globs to a holder id; each matching claim is a
// heartbeat file under `<git rev-parse --git-common-dir>/vibe-locks/`
// (`res-<hash>.json`) carrying holder, sessionId, rootId and heartbeatAt, and
// is live while heartbeatAt is within the TTL. A session writes/refreshes its
// own claim when it touches a reserved path; sessions sharing a root (a main
// session and its subagents) never conflict. `workspace.reserveOverride: true`
// in the config is the escape hatch (pi's override action has no Vibe tool
// surface). workspace.lockScope "repo" compares repo-relative paths.
// Fails open on any error (including not being in a git repo), which is
// recorded as a once-per-session degradation notice naming this guardrail
// (spec R5).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "./lib/config.mjs";
import { reservationMatches } from "./lib/editinfo.mjs";
import { allow, cwdOf, deny, note, readStdinJson, rootIdOf, shortTool } from "./lib/hookio.mjs";
import { recordDegradation } from "./lib/state.mjs";

/** Guardrail id for the R5 fail-open degradation notice. */
const GUARDRAIL = "reserve-lock";

const LOCKS_DIRNAME = "vibe-locks";
const DEFAULT_TTL_MS = 15 * 60_000;
const ttlMs = () => {
	const fromEnv = Number(process.env.MAV_LOCK_TTL_MS);
	return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_TTL_MS;
};

const hash = (text) => {
	let value = 5381;
	for (let i = 0; i < text.length; i += 1) value = ((value << 5) + value + text.charCodeAt(i)) >>> 0;
	return value.toString(16);
};

const gitOut = (cwd, args) => {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 });
	if (result.error || result.status !== 0) return null;
	return String(result.stdout ?? "").trim();
};

const lockFileFor = (locksDir, lockScope, glob) => join(locksDir, `res-${hash(`${lockScope}:${glob}`)}.json`);

const payload = readStdinJson();
if (!payload) allow();

try {
	main(payload);
} catch {
	// fail open — but record and surface the degradation once per session (R5);
	// the write still proceeds
	const notice = recordDegradation(rootIdOf(payload), payload.turn_id ?? null, GUARDRAIL);
	if (notice) note(notice);
}
allow();

function main(payload) {
	if (payload.hook_event_name !== "pre_tool") return;
	const short = shortTool(payload.tool_name);
	if (short !== "write_file" && short !== "edit") return;

	const cwd = cwdOf(payload);
	const { config } = loadConfig(cwd);
	const globs = Object.keys(config.reservations);
	if (globs.length === 0) return;
	if (config.reserveOverride) return; // config escape hatch

	const input = payload.tool_input ?? {};
	const rawPath =
		typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : "";
	if (!rawPath.trim()) return; // nothing to judge: fail open
	const absPath = resolve(cwd, rawPath.trim());

	const commonDir = gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!commonDir) return; // not a git repo: no shared lock store, fail open
	const repoRoot = gitOut(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
	const locksDir = join(commonDir, LOCKS_DIRNAME);

	const sessionId = String(payload.session_id ?? "unknown");
	const rootId = rootIdOf(payload);
	const now = Date.now();
	const ttl = ttlMs();

	const matched = globs.filter((glob) => reservationMatches(glob, absPath, cwd, config.lockScope, repoRoot));
	if (matched.length === 0) return;

	// Refuse when any matched glob is held live by another root session.
	for (const glob of matched) {
		const lockFile = lockFileFor(locksDir, config.lockScope, glob);
		let lock = null;
		try {
			lock = JSON.parse(readFileSync(lockFile, "utf8"));
		} catch {
			lock = null; // no claim yet, or unreadable: free
		}
		const live = Boolean(
			lock &&
				typeof lock.heartbeatAt === "number" &&
				now - lock.heartbeatAt <= ttl &&
				lock.rootId !== rootId,
		);
		if (live) {
			const holder = typeof lock.holder === "string" && lock.holder ? lock.holder : "another session";
			deny(
				`"${rawPath}" is reserved by ${holder} (session ${lock.sessionId ?? "?"}, pattern "${glob}", ` +
					`heartbeat ${new Date(lock.heartbeatAt).toISOString()}). ` +
					"Another live session holds this path; coordinate before writing, or set workspace.reserveOverride in .vibe/orchestrator.json to proceed anyway.",
			);
		}
	}

	// Claim / refresh our own heartbeat on every matched reserved path we touch.
	mkdirSync(locksDir, { recursive: true });
	for (const glob of matched) {
		const lockFile = lockFileFor(locksDir, config.lockScope, glob);
		const record = {
			version: 1,
			glob,
			scope: config.lockScope,
			holder: config.reservations[glob],
			sessionId,
			rootId,
			cwd,
			heartbeatAt: now,
			ttlMs: ttl,
		};
		try {
			const tmp = `${lockFile}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(record, null, 2));
			renameSync(tmp, lockFile);
		} catch {
			// a failed heartbeat must not block the write: the claim is advisory
		}
	}

	// Sweep expired claims best-effort while we are here.
	try {
		for (const entry of readdirSync(locksDir)) {
			if (!entry.startsWith("res-") || !entry.endsWith(".json")) continue;
			try {
				const lock = JSON.parse(readFileSync(join(locksDir, entry), "utf8"));
				if (typeof lock.heartbeatAt === "number" && now - lock.heartbeatAt > ttl) rmSync(join(locksDir, entry), { force: true });
			} catch {
				// unreadable claim: leave it; the TTL check above already ignores it
			}
		}
	} catch {
		// best-effort only
	}
}
