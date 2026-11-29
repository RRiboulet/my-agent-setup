---
status: ready
blocked-by: []
---

# 08: fix final-review findings — R2 cumulative line budget, stale plugin SKILL.md, inert delegation `block` key

**Blocked by:** None (works on the integration tip; all of 01–07 are merged)
**Status:** ready

## What to build

The final reviewer rejected `5d6a309..delegation-roundtrip-reduction` on one HIGH finding plus
three fixable MEDIUM/LOW ones. This ticket fixes all of them:

- **F1 (HIGH) — R2/AC2 not delivered:** the spec requires `maxEditLines` as a *per-turn total
  across the edited files*, but both harnesses check only per-edit lines
  (`.pi/extensions/orchestrator/delegation.ts` `evaluateParentWrite` `changedLines >
  maxEditLines`; `vibe-plugin/.../parent-gate.mjs` same shape). Add a per-turn cumulative
  changed-lines accumulator in the turn state of both harnesses, checked alongside the
  distinct-file count, layered under R1 (first line-cap offense warns + steers, second
  hard-denies with the `coder` routing reason). Resets per turn.
- **F2 (MEDIUM) — docs/code mismatch:** after F1 the harness docs (which already claim the
  cumulative budget) become true; also align pi's injected `formatDelegationSection` text to
  say "≤ maxEditLines changed lines in total across up to maxEditedFilesPerTurn files per
  turn" so prompt, docs, and code agree.
- **F3 (MEDIUM) — stale plugin doc:** `vibe-plugin/skills/delegation/SKILL.md` still shows
  `"maxEditedFilesPerTurn": 1` and omits `softFirstOffense`, `discoveryReclassifyRefill`,
  `block.waitForSubagents`; update its schema example and defaults list to the shipped values.
- **F4 (LOW) — two owners for one key:** `delegation.ts` `DelegationBlockConfig`
  (`block.waitForSubagents` inside the `"delegation"` section) is accepted-but-inert; the
  gate config owns the effective key. Remove the delegation-side duplicate (type, default,
  merge functions, the `readDelegationConfig` top-level `block` merge into delegation config)
  so the top-level `block` of `.pi/orchestrator.json` is the single effective path via the
  gate config; update layering/parity tests, `orchestrator.example.json`, and the Vibe
  README schema notes. Vibe's `config.mjs` keeps its inert key for schema parity (already
  documented as pi-only behavior).
- **F5 (LOW, accept-with-notes):** the R5 fail-open notice can repeat when the `PLUGIN_DATA`
  state layer itself is broken (deliberate: visibility beats bookkeeping). No code change;
  amend spec AC5 wording to "one notice per guardrail per session under normal state
  operation (best-effort; may repeat if the state layer itself fails open)".
- Touch up the CHANGELOG `## Unreleased` R2 entry to say the line budget is a per-turn total
  across the edited files.

## Scope

- pi: `delegation.ts` (accumulator check + remove inert block key), `delegation-runtime.ts`
  (turn-state field + reset), tests
- Vibe: `parent-gate.mjs` + `lib/state.mjs` (accumulator in per-turn state), tests,
  `skills/delegation/SKILL.md`
- docs: `docs/harness/extensions.md`, `docs/harness/vibe.md`, `docs/harness/subagents.md`,
  `vibe-plugin/README.md`, `orchestrator.example.json`, `CHANGELOG.md`, the spec's AC5

## Acceptance criteria

- [ ] pi: two 15-line edits on two read files in one turn → the second is the first
      line-cap offense (R1 warn + proceed), further overflow hard-denies routing to `coder`;
      accumulator resets per user prompt; `maxEditLines` still bounds single edits
- [ ] Vibe: identical cumulative semantics in the parent gate, per-turn state, tested
- [ ] `SKILL.md` schema example and defaults match the shipped config keys/values
- [ ] pi no longer accepts an inert `block` under `"delegation"`; top-level `block` remains
      the effective path; layering/parity tests updated accordingly
- [ ] Spec AC5 amended; all docs match code
- [ ] Full suites green (commands below); red-green proof for the accumulator (neuter it →
      new tests red → restore → green)

## Validation

`node --test .pi/extensions/subagent/test/orchestrator-*.test.ts`,
`node --test vibe-plugin/tests/*.test.mjs`,
`node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts` (re-run any
failure alone per AGENTS.md; the btw-mirror / devc-doctor / catalogue `--check` failures are
pre-existing environment issues), `python3 scripts/validate.py`, `bash scripts/test.sh`,
changelog-structure tests, `node tools/branch-base.mjs`.

## Rules for this work

Worktree branch `drr/ticket-08` off `delegation-roundtrip-reduction`; do not commit or push
unless asked (you commit on your own worktree branch only). LF endings. Never push.
