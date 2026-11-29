---
status: ready
blocked-by: ["02", "03", "04", "05", "06"]
---

# 07: Docs, changelog, and full cross-harness verification for the delegation rework

**Blocked by:** 02, 03, 04, 05, 06
**Status:** ready

## What to build

The user-facing documentation matches the new behavior on both harnesses, the
changelog records the rework under `## Unreleased`, and the full test matrix is
run and green: pi orchestrator suites, the whole subagent extension test tree,
and all Vibe plugin suites. This is the integration ticket that proves the five
behavior tickets compose without drift between the two loaders.

## Scope

- `docs/harness/extensions.md`, `docs/harness/vibe.md`, `docs/harness/subagents.md`:
  parent cap numbers, warn-once semantics, refill and park defaults, pi-only vs
  Vibe-only parity notes (discovery budgets and settle-parking are pi-only;
  fail-open notice is Vibe-only)
- `vibe-plugin/README.md` schema/behavior sections match the plugin as shipped
- `CHANGELOG.md` `## Unreleased` gets entries for R1–R5 in the file's existing
  style (why, not just what), citing this spec
- Final verification pass over both test trees plus the changelog-structure tests

## Acceptance criteria

- [ ] Every behavior change from tickets 02–06 is reflected in the harness docs and plugin README, including the pi/Vibe parity notes
- [ ] `CHANGELOG.md` Unreleased documents the rework; `node --test .pi/extensions/subagent/test/changelog-structure.test.ts` green
- [ ] Full matrix green: `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts`, `node --test vibe-plugin/tests/*.test.mjs`, `python3 scripts/validate.py`, `bash scripts/test.sh`
- [ ] pi/Vibe defaults diff is empty for every key (parity re-check after all flips)

## Validation

The commands listed above, run per `AGENTS.md` Tests; report outputs. Covers spec
Acceptance criteria AC1–AC5 as an integrated whole plus Constraints.

## Rules for this work

Same branch (`delegation-roundtrip-reduction`); do not commit or push unless asked.
LF endings.
