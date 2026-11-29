---
status: done
blocked-by: ["02", "05"]
---

# 06: CHANGELOG Unreleased + final full verification

**Blocked by:** 02, 05
**Status:** done

## What to build

The `## Unreleased` section describes the change as shipped: waves removed from both
harnesses, Pragmatic Orchestrator delegation kept on pi and ported to Vibe as
config-armed hooks with enforce-by-default. The whole repo gate is green.

## Scope

- Rewrite the `## Unreleased` section of `CHANGELOG.md` (keep it the H2 on top, newest
  major only, union-merge attribute intact): wave removal (pi extension files, command,
  tool, gate condition, tests, specs, docs), vibe-plugin 0.3.0 restructure, the new
  `.vibe/orchestrator.json` delegation config + hooks + `/delegation` skill, model
  ladder notes if changed. Historical entries below stay untouched.
- Run the full verification gate and fix anything it flags.

## Acceptance criteria

- [ ] `node --test .pi/extensions/subagent/test/changelog-structure.test.ts` and `changelog-union-attribute.test.ts` pass
- [ ] Full gate green: `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts`, `node --test vibe-plugin/tests/*.test.mjs`, `python3 scripts/validate.py`, `bash scripts/test.sh`, `node tools/skills-index.mjs --check`, `node tools/branch-base.mjs`, `node skills/prevent-recurrence/scripts/rule-table.mjs check AGENTS.md`

## Validation

The gate commands above. Covers spec R13, R14 (CHANGELOG).

## Rules for this work

Branch `remove-waves-pragmatic-orchestrator-only`. Do NOT commit/push unless the user
asks. LF endings. Report the gate output.
