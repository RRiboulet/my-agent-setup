---
status: done
blocked-by: ["03"]
---

# 04: vibe — delegation core: config schema, guardrail hooks, loop breaker, locks, commit + settle gates

**Blocked by:** 03
**Status:** done

## What to build

The Vibe plugin enforces the Pragmatic Orchestrator deterministically via hooks armed by
a config file: parent session is orchestrator-only in `enforce` mode (default), with
`!direct` single-turn bypass, pi-parity edit caps, a loop breaker, file-based reserve
locks, a verify-marker commit gate, and a settle-time verify hook. All hook state lives
in `PLUGIN_DATA` (session/turn-scoped) or the git common dir (locks); hook errors fail
open.

## Scope

- **Config schema** (documented in `vibe-plugin/README.md` by ticket 05): project
  `.vibe/orchestrator.json` overrides user `~/.vibe/orchestrator.json`; keys mirror pi:
  `delegation.mode` (`enforce` default when unconfigured; `warn`/`off`),
  `delegation.directPrefix` (`!direct`), `maxEditedFilesPerTurn` (1),
  `maxEditLines` (20), `steerUnlockThreshold` (2); `verification.command`;
  `workspace.lockScope`; Vibe-only `reservations` (path globs → holder id) and
  `loopBreaker` (repeat limit 3, window 40, 1 block/turn).
- **Hooks** in `ai.mistral.vibe/hooks.toml` + scripts in `ai.mistral.vibe/scripts/`:
  1. `delegation-parent-gate` (`pre_tool` on write/edit/shell tools): re-key the kept
     `parent-gate.mjs` allowlist logic to the new config; enforce = deny `write_file`,
     cap `edit` (read-this-session files recorded via `post_tool` on `read_file`,
     ≤1 file/turn, ≤20 changed lines from the input diff), read-only shell only +
     `git add … && git commit …` bookkeeping; 2 steers (`agents.*` message tools)
     unlock editing for the turn; `parent_session_id` set → never gated; `warn` →
     `system_message` only.
  2. `delegation-direct` (`pre_agent` on main): case-insensitive `!direct` prefix →
     strip via `prompt` rewrite + one-shot marker consumed by hook 1. Guardrails only,
     never locks/commit gates.
  3. `delegation-loop-breaker` (`pre_tool`): deny the 4th identical call in a 40-call
     window, ≤1 deny per turn.
  4. `delegation-reserve-lock` (`pre_tool` on write/edit): refuse paths reserved by
     another live session (heartbeat files + TTL under `git rev-parse
     --git-common-dir`/vibe-locks), name the holder; config `override` escape.
  5. `delegation-commit-gate` (`pre_tool` on shell commit/push/gh-pr commands): deny
     unless a verify marker in `PLUGIN_DATA` is newer than the last recorded edit.
  6. `delegation-settle-verify` (`post_agent` on main): run `verification.command` when
     configured, write the marker on success, deny on failure (Vibe's 3/turn budget =
     attemptCap analog).
- **Tests**: one `node --test` suite per hook in `vibe-plugin/tests/` using stdin-payload
  fixtures (style of the old gate suites); red-green proof for the parent gate (neuter →
  red → restore → green); a live smoke script against a fixture project asserting
  deny/allow JSON per scenario.

## Acceptance criteria

- [ ] Each hook has a green suite; smoke shows: main `write_file` denied / child allowed; edit caps + steer-unlock; `!direct` bypasses once; 4th identical call denied; foreign-held reservation refused with holder named; commit denied without fresh marker, allowed with one; settle hook runs `verification.command`
- [ ] `node --test vibe-plugin/tests/*.test.mjs` fully green; red-green evidence reported
- [ ] No wave references: `grep -ri "wave" vibe-plugin/ai.mistral.vibe/` clean

## Validation

`node --test vibe-plugin/tests/*.test.mjs` + the fixture smoke. Covers spec R4–R10.

## Rules for this work

Branch `remove-waves-pragmatic-orchestrator-only`. Do NOT commit/push. LF endings.
Reuse `parent-gate.mjs`/`orchestrator-context.mjs` (kept by 03) — re-key, don't rewrite
from scratch. Report hooks added, test output, smoke results.
