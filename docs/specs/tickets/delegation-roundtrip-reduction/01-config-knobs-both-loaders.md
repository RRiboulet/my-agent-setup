---
status: done
blocked-by: []
---

# 01: Config knobs for the rework, added to both delegation loaders with behavior-preserving defaults

**Blocked by:** None (can start immediately)
**Status:** done

## What to build

The four new delegation settings from the spec exist as first-class config keys in
both harnesses — pi's layered delegation config (built-in defaults → global
`orchestrator-delegation.json` → trusted project `.pi/orchestrator.json` → env
override) and Vibe's (built-in defaults → user `~/.vibe/orchestrator.json` → project
`.vibe/orchestrator.json`) — with identical names, layered-merge semantics, and
validation warnings. Defaults preserve today's behavior exactly
(`softFirstOffense: false`, `maxEditedFilesPerTurn: 1`, `discoveryReclassifyRefill:
false`, `block.waitForSubagents: false`); each behavior ticket flips its own default.

## Scope

- pi: the `DelegationConfig` type, default constant, and per-layer merge/warning
  functions in the orchestrator delegation module; the example project config
  documents the new keys.
- Vibe: the plugin's `DEFAULT_CONFIG` and layered merge in its config lib (project
  wins over user), plus the schema documentation in the plugin README.
- Enforcement code is untouched by this ticket; workers stay ungated.

## Acceptance criteria

- [ ] Both loaders accept `delegation.softFirstOffense`, `delegation.maxEditedFilesPerTurn`, `delegation.discoveryReclassifyRefill`, and `block.waitForSubagents` at every layer, project over user/global, env override last
- [ ] Invalid values (wrong type, non-positive int) produce a warning, never a throw; a default setup reports `warnings: []`
- [ ] Defaults equal current behavior: enforce mode, 1 file/turn, 20 lines, no refill, settle blocks
- [ ] pi/Vibe key names and defaults are identical (parity check in tests)

*(Ticket-09 amendment, 2026-11-30: accepted deviation from AC1 as written —
pi's env layer (`PI_ORCHESTRATOR_DELEGATION`) carries only `mode` and remains
mode-only; the four new keys are accepted at the global and project layers,
with the layering above unchanged for them.)*

## Validation

`node --test .pi/extensions/subagent/test/orchestrator-delegation.test.ts` (config
layer cases) and `node --test vibe-plugin/tests/config.test.mjs`. Covers spec
Constraints (schema parity, backward compat, warnings).

## Rules for this work

Feature branch off `dev` named `delegation-roundtrip-reduction`; do not commit or
push unless asked. LF endings.
