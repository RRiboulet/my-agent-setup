---
status: ready
blocked-by: ["01"]
---

# 03: R2 — parent edit cap becomes 2 files within the 20-line total budget (pi + Vibe)

**Blocked by:** 01
**Status:** ready

## What to build

The per-turn parent edit cap changes from "at most 1 file" to "at most
`maxEditedFilesPerTurn` files (default 2) AND at most `maxEditLines` (20) total
changed lines across those files" — the combined-budget semantics the enforcement
already computes; the blunt part was only the file count of 1. A two-file 10-line
fix now stays in the parent instead of forcing a `coder` spawn; a third file, or
crossing the line total, still delegates with the existing routing message.

## Scope

- Flip the `maxEditedFilesPerTurn` default from 1 to 2 in pi's default delegation
  config and Vibe's `DEFAULT_CONFIG` (same key, same value — parity)
- Confirm both enforcement points (pi tool-call guard, Vibe parent gate) already
  check files and lines together; fix only if either checks them independently
- Docs strings that say "1 file per turn" in the injected context are parameterized
  from config, not hardcoded

## Acceptance criteria

- [ ] Parent can edit 2 different files in one turn when total changed lines ≤ 20
- [ ] A 3rd file in the same turn, or exceeding 20 total lines, is denied/allowed-with-steer per ticket 02's warn-once and routes to `coder`
- [ ] Configured `maxEditedFilesPerTurn` values other than 2 are honored in both harnesses
- [ ] Unread-file rule unchanged: edits still require the file to have been read this session

## Validation

Extend the cap matrices in `orchestrator-delegation.test.ts` (pi) and
`parent-gate.test.mjs` (Vibe); both suites green. Covers spec R2 / AC2.

## Rules for this work

Same branch (`delegation-roundtrip-reduction`); do not commit or push unless asked.
LF endings.
