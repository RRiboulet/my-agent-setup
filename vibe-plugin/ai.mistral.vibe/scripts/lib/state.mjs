// Cross-call hook state. Vibe hooks are stateless processes, so all state that
// must survive across calls lives in PLUGIN_DATA (writable, provided to plugin
// hooks via the environment), keyed by session and reset per turn. The git
// common dir carries the reserve locks instead (see delegation-reserve-lock).
//
// State file: `$PLUGIN_DATA/state/<session>.json`
//
//   {
//     "version": 1,
//     "sessionId": "…",
//     "turnId": "turn-…",            // the turn the `turn` block belongs to
//     "turn": {                       // reset whenever turnId changes
//       "editedFiles": ["/abs/…"],    // files the parent gate let through this turn
//       "editedLines": 0,             // cumulative changed lines across those files
//                                     // this turn (spec R2 ticket 08: maxEditLines
//                                     // is a per-turn TOTAL, not per edit)
//       "warnedRules": ["write", …],  // rules already soft-warned this turn (spec
//                                     // R1: warn-once per rule per turn)
//       "steerCount": 0,              // agents.* steers this turn
//       "editUnlocked": false,        // steer threshold reached → editing unlocked
//       "directBypass": false,        // one-shot !direct marker for this turn
//       "loopBlocks": 0               // loop-breaker denials this turn
//     },
//     "readFiles": ["/abs/…"],       // files read this session (post_tool read_file)
//     "lastEditAt": 0,               // ms timestamp of the last successful write/edit
//     "verifyMarkerAt": 0,           // ms timestamp of the last successful verification
//     "loopCalls": ["sig", …],       // signatures of the last ≤ window tool calls
//     "degradations": { "parent-gate": "2026-…Z" }  // session-level (never reset per
//                                // turn): guardrail id → first fail-open error, R5
//   }
//
// Tool calls inside one LLM turn run concurrently and their hook chains run in
// parallel, so every read-modify-write goes through `withSessionState`, which
// serializes on a mkdir lock with a stale-lock takeover; on lock timeout it
// proceeds unlocked (fail open) rather than blocking the session.
//
// R5 (fail-open visibility): when a guardrail hook hits an internal error and
// fails open, `recordDegradation` / `guardedSessionState` record a one-time
// per-session entry in `degradations` and return the notice to surface, so
// enforcement degradation is visible exactly once while the action proceeds.

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const LOCK_TIMEOUT_MS = 4_000;
const STALE_LOCK_MS = 10_000;

/** Where this plugin keeps hook state (PLUGIN_DATA when Vibe provides it). */
export function dataDir() {
	const fromEnv = process.env.PLUGIN_DATA;
	if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv;
	return join(tmpdir(), "my-agent-vibe-plugin-data");
}

const safeName = (value) => String(value ?? "unknown").replace(/[^A-Za-z0-9_.-]/g, "_");

export function sessionStatePath(sessionId) {
	return join(dataDir(), "state", `${safeName(sessionId)}.json`);
}

function freshTurn() {
	return {
		editedFiles: [],
		editedLines: 0,
		warnedRules: [],
		steerCount: 0,
		editUnlocked: false,
		directBypass: false,
		loopBlocks: 0,
	};
}

export function defaultState(sessionId) {
	return {
		version: 1,
		sessionId: String(sessionId ?? "unknown"),
		turnId: null,
		turn: freshTurn(),
		readFiles: [],
		lastEditAt: 0,
		verifyMarkerAt: 0,
		loopCalls: [],
		degradations: {},
	};
}

/** Reset the per-turn block when the turn changed; returns the current turn block. */
export function ensureTurn(state, turnId) {
	const key = turnId || "turn-unknown";
	if (state.turnId !== key) {
		state.turnId = key;
		state.turn = freshTurn();
	}
	if (!state.turn || typeof state.turn !== "object") state.turn = freshTurn();
	// Turn blocks written by an older plugin version may lack newer fields.
	if (!Array.isArray(state.turn.warnedRules)) state.turn.warnedRules = [];
	if (typeof state.turn.editedLines !== "number") state.turn.editedLines = 0;
	return state.turn;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function acquireLock(lockDir) {
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	for (;;) {
		try {
			mkdirSync(lockDir);
			return true;
		} catch {
			// Lock exists: take it over when stale, else wait.
			try {
				const stats = statSync(lockDir);
				if (Date.now() - stats.mtimeMs > STALE_LOCK_MS) {
					rmSync(lockDir, { recursive: true, force: true });
					continue;
				}
			} catch {
				// Lock vanished between mkdir and stat: retry immediately.
				continue;
			}
			if (Date.now() >= deadline) return false; // fail open, unlocked
			sleep(25);
		}
	}
}

/**
 * Run `fn(state, turn)` against the session's state file under the lock and
 * persist the result. Returns `{ state, result, failed }` where `result` is
 * what `fn` returned; `fn` returning `false` skips the write. Never throws: a
 * state error degrades to fail-open (`{ state: undefined, result: undefined,
 * failed: true }`), and `failed` tells guardrail hooks (via
 * `guardedSessionState`) that the run silently degraded.
 */
export function withSessionState(sessionId, turnId, fn) {
	const file = sessionStatePath(sessionId);
	try {
		mkdirSync(dirname(file), { recursive: true });
	} catch {
		return { state: undefined, result: undefined, failed: true };
	}
	const lockDir = `${file}.lock`;
	const locked = acquireLock(lockDir);
	try {
		let state = defaultState(sessionId);
		try {
			const parsed = JSON.parse(readFileSync(file, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				state = { ...defaultState(sessionId), ...parsed };
			}
		} catch {
			// missing or malformed state: start fresh
		}
		const turn = ensureTurn(state, turnId);
		const result = fn(state, turn);
		if (result !== false) {
			const tmp = `${file}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(state, null, 2));
			renameSync(tmp, file);
		}
		return { state, result, failed: false };
	} catch {
		return { state: undefined, result: undefined, failed: true }; // fail open: never fail the hook run because of state
	} finally {
		if (locked) {
			try {
				rmSync(lockDir, { recursive: true, force: true });
			} catch {
				// a stale lock is taken over by the next caller
			}
		}
	}
}

// --- R5: fail-open degradation notices ----------------------------------------

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Guardrail ids → the names the degradation notice uses (spec R5). */
const GUARDRAIL_LABELS = {
	"parent-gate": "parent gate",
	"loop-breaker": "loop breaker",
	"reserve-lock": "reserve lock",
	"commit-gate": "commit gate",
	"settle-verify": "settle verify",
};

/**
 * The session-level notice surfaced once per session when a guardrail hook
 * hits an internal error and fails open: it names the degraded guardrail and
 * states that the gated action still proceeded (fail-open is unchanged).
 */
export function degradationNotice(guardrail) {
	const label = GUARDRAIL_LABELS[guardrail] ?? String(guardrail ?? "unknown");
	return (
		`Guardrail degraded (fail-open): the delegation ${label} hook hit an internal error, ` +
		`so the gated action proceeded without its check. The ${label} stays degraded for this session; ` +
		"this notice is shown once per session."
	);
}

/**
 * R5: record a guardrail fail-open error in the session state (`degradations`)
 * and return the degradation notice for the hook to emit — `null` when this
 * guardrail already degraded earlier in the session, so the notice surfaces
 * exactly once per session per guardrail. Never throws: when the state layer
 * itself fails open, the notice is still returned (visibility beats
 * bookkeeping) even though it cannot then be recorded as once-only.
 */
export function recordDegradation(sessionId, turnId, guardrail) {
	const key = String(guardrail ?? "unknown");
	let already = false;
	withSessionState(sessionId, turnId, (state) => {
		if (!isRecord(state.degradations)) state.degradations = {};
		if (state.degradations[key]) {
			already = true;
			return null;
		}
		state.degradations[key] = new Date().toISOString();
		return true;
	});
	if (already) return null;
	return degradationNotice(key);
}

/**
 * R5 wrapper for the guardrail hooks: like `withSessionState`, but when the
 * state layer fails open internally (`failed: true`) it also records the
 * degradation and returns the once-per-session `notice` for the hook to emit
 * (`{ state, result, failed, notice }`). The gated action still proceeds — a
 * crashed hook never denies.
 */
export function guardedSessionState(sessionId, turnId, guardrail, fn) {
	const outcome = withSessionState(sessionId, turnId, fn);
	if (!outcome.failed) return { ...outcome, notice: null };
	return { ...outcome, notice: recordDegradation(sessionId, turnId, guardrail) };
}
