---
status: done
blocked-by: ["01"]
---

# 02: pi — docs and pointers no longer reference the wave

**Blocked by:** 01
**Status:** done

## What to build

Every living document and pointer describes the Pragmatic Orchestrator only: no
`/orchestrate`, `orchestrator_wave`, ticket waves, or `.vibe/wave.json` as current
behavior. Historical CHANGELOG entries and archived spec tickets stay as records.

## Scope

- Delete `docs/specs/2026-11-24-orchestrate-tiered-subagent-dispatch.md` and
  `docs/specs/tickets/orchestrate/`.
- Rewrite wave sections in `docs/harness/extensions.md`, `docs/harness/workflow-schema.md`,
  `docs/harnesses.md` (extension matrix row and Pragmatic Orchestrator section),
  `AGENTS.md`, `README.md`: remove the tiered-wave runner from the feature list; keep
  and emphasize `/delegation`, `!direct`, `/gate`, loop breaker, advisor, locks, event bus.
- Rewrite the `/orchestrate` pointers in `skills/implement/SKILL.md` and
  `skills/to-tickets/SKILL.md` to point at `/delegation` (to-tickets itself stays).
- Neutralize passing wave mentions in the 2026-11-26 / 2026-11-27 / 2026-11-29 specs
  where they describe live behavior (leave their historical "found in proof" notes).
- Do NOT touch CHANGELOG (ticket 06), `vibe-plugin/`, or `.pi/` code (ticket 01).

## Acceptance criteria

- [ ] `grep -rn "orchestrator_wave\|/orchestrate\|wave\.json" AGENTS.md README.md docs/harness docs/harnesses.md skills/` returns no live references
- [ ] `python3 scripts/validate.py` and `node tools/skills-index.mjs --check` pass
- [ ] `node --test .pi/extensions/subagent/test/checks-parity.test.ts` passes (AGENTS.md Tests list vs CI unchanged in commands)

## Validation

`python3 scripts/validate.py`, `node tools/skills-index.mjs --check`, checks-parity test.
Covers spec R1 (docs half) and R14 (pi part).

## Rules for this work

Branch `remove-waves-pragmatic-orchestrator-only`. Do NOT commit/push. LF endings.
Report files changed and check output.
