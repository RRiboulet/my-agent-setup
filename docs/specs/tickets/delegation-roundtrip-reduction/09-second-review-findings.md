---
status: done
blocked-by: []
---

# 09: fix second-review findings — changelog placement, spec and ticket amendments

**Blocked by:** None (works on `delegation-roundtrip-reduction`; all of 01–08 are merged)
**Status:** done

## What to build

A second independent review of the PR rejected `d249522..delegation-roundtrip-reduction`
on one HIGH finding plus three documentation-amendment ones. This ticket fixes all
of them; none touch behavior code:

- **F1 (HIGH) — CHANGELOG entries landed in a released section:** every entry this
  PR added was appended to the released `## v2.2.1 — 2026-11-29` section instead
  of `## Unreleased` (which stood empty near the top). Moved the `Changed:` block
  verbatim (no rewording, same order) from the v2.2.1 section into `## Unreleased`,
  per `skills/update-changelog`. After the move the v2.2.1 section is
  byte-identical to the base: `git diff d249522..HEAD -- CHANGELOG.md` shows
  additions only under `## Unreleased` and zero other changes.
- **F2 (LOW) — ticket 07 status mismatch:** the body said `**Status:** ready`
  while the frontmatter said `status: done`. Body synced to `done`, matching the
  sibling tickets.
- **F3 (MEDIUM) — stale spec Constraints:** the Constraints section still asserted
  the new keys exist "with identical names and defaults" in both harnesses, and
  (per ticket 01's reading) that pi's `DelegationConfig`/env layers carry
  `block.waitForSubagents` at every layer. Amended to the shipped reality: on pi
  `block.waitForSubagents` lives only in the top-level `block` (gate config,
  project file) after ticket 08/F4 removed the delegation-side mirror; on Vibe
  `discoveryReclassifyRefill` and `block.waitForSubagents` are accepted-but-inert
  at `false` (pi defaults `true`). Marked as a ticket-09 amendment, dated
  2026-11-30.
- **F4 (MEDIUM) — ticket 01 AC overstates the env layer:** its AC said every new
  key is accepted "at every layer … env override last", but pi's env layer
  (`PI_ORCHESTRATOR_DELEGATION`) carries only `mode`. Added a dated amendment
  note recording the accepted deviation: the env layer remains mode-only; the new
  keys are accepted at the global and project layers.

## Scope

- docs only: `CHANGELOG.md`,
  `docs/specs/2026-11-29-delegation-roundtrip-reduction.md`,
  `docs/specs/tickets/delegation-roundtrip-reduction/01-config-knobs-both-loaders.md`,
  `docs/specs/tickets/delegation-roundtrip-reduction/07-docs-changelog-verification.md`
- No behavior changes; the correctness edge cases deliberately left open (the
  unbounded warned edit, the failed-edit refund, Vibe's `delegation.block`
  warning) stay open.

## Acceptance criteria

- [ ] `CHANGELOG.md`: the PR's entries sit under `## Unreleased`; the v2.2.1
      section is byte-identical to the base (`git diff d249522..HEAD --
      CHANGELOG.md` shows Unreleased-only additions)
- [ ] `node --test .pi/extensions/subagent/test/changelog-structure.test.ts` passes
- [ ] Ticket 07 shows `done` in both frontmatter and body
- [ ] Spec Constraints and ticket 01 AC carry the ticket-09 amendments, dated
      2026-11-30, stating the shipped reality
- [ ] `python3 scripts/validate.py` passes

## Rules for this work

Worktree on `delegation-roundtrip-reduction` at the PR head; single commit per
`skills/commit`; push to the PR branch when asked. LF endings. Do not rewrite
earlier commits.
