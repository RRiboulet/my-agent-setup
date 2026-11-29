---
status: done
blocked-by: []
---

# 03: vibe — strip the wave from vibe-plugin/, keep role profiles

**Blocked by:** None (can start immediately, parallel with 01)
**Status:** in_progress

## What to build

`vibe-plugin/` no longer ships any wave machinery: no `/orchestrate` skill, no frontier
calculator, no wave-keyed hooks, no example tickets. The plugin manifest is de-waved
and bumped; the four role agent profiles stay (their model pins unchanged). The
remaining suites are green.

## Scope

- Delete `vibe-plugin/skills/orchestrate/` (SKILL.md + `scripts/frontier.mjs`),
  `vibe-plugin/examples/`, and the wave-keyed hooks + scripts + tests: `wave-commit-gate`
  (`commit-gate.mjs`), `wave-verify-gate` (`verify-gate.mjs`) in
  `ai.mistral.vibe/hooks.toml` and `ai.mistral.vibe/scripts/`, plus
  `tests/commit-gate.test.mjs`, `tests/verify-gate.test.mjs`, `tests/frontier.test.mjs`.
- **Keep on disk, unwired, for ticket 04 to re-key:** the uncommitted
  `ai.mistral.vibe/scripts/parent-gate.mjs` and `orchestrator-context.mjs` and their
  tests — remove them from `hooks.toml` but do not delete the files (they are untracked;
  deleting loses the tested allowlist logic).
- `hooks.toml` ends up with no `[[hooks]]` entries (ticket 04 adds the delegation
  hooks) — an empty hooks file or one with only comments is fine.
- `plugin.json`: version `0.3.0`, description/keywords no longer mention waves.
- Agent profiles `coder/explore/reviewer/security-reviewer.toml`: keep models as pinned
  (`mistral-medium-latest`, `deepseek-v4-1-flash-1017`, `mistral-large-latest` ×2);
  remove wave wording from instructions/descriptions (e.g. "spawn during orchestrate
  waves" → delegation context).
- Keep `tests/agent-profiles.test.mjs` green (adjust only if it references deleted
  files); keep `docs/skill-porting-notes.md`.
- Do NOT touch `.pi/`, docs outside `vibe-plugin/` (ticket 05 owns vibe docs),
  `scripts/install.sh` / `scripts/test.sh` (they only assert the plugin dir/manifest
  exist), or CHANGELOG (ticket 06).

## Acceptance criteria

- [ ] `grep -ri "wave\|orchestrate" vibe-plugin/` shows no live wave references (README rewrite is ticket 05, so limit this ticket's grep to `plugin.json`, `ai.mistral.vibe/`, `skills/`, `tests/`, `examples/`)
- [ ] `plugin.json` version is `0.3.0`, name still `my-agent-vibe`, namespace `mav`
- [ ] `node --test vibe-plugin/tests/*.test.mjs` passes on the remaining suites
- [ ] `bash scripts/test.sh` stays green

## Validation

`node --test vibe-plugin/tests/*.test.mjs` and `bash scripts/test.sh`. Covers spec R3.

## Rules for this work

Branch `remove-waves-pragmatic-orchestrator-only`. Do NOT commit/push. LF endings.
The working tree carries last session's uncommitted changes — fold them per Scope, do
not revert them. Report files changed/deleted and test output.
