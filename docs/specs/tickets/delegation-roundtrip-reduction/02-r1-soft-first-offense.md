---
status: ready
blocked-by: ["01"]
---

# 02: R1 — soft first offense per rule per turn, then hard deny (pi + Vibe)

**Blocked by:** 01
**Status:** ready

## What to build

In `enforce` mode, the first violation of a given parent rule (direct write, edit
of an unread file, edit-line cap, edit-file cap, discovery-budget overflow) in a
turn is allowed once with a steering warning that names the role to delegate to;
the second violation of the same rule in the same turn hard-denies with the
existing role-routing reason. Per-rule, per-turn warn-once state only — no global
relaxation. `!direct`, `warn`, and `off` modes are unchanged, and the steer-unlock
mechanic (2 steers to a stalled child unlocks editing for the turn) keeps working
on top.

## Scope

- pi: the parent tool-call guard in the orchestrator delegation module consults
  per-rule warn-once state held in the turn state (delegation runtime); denial
  reason strings are reused verbatim for both the warning and the deny
- Vibe: the `pre_tool` parent gate applies the same warn-once accounting using its
  existing per-turn state, emitting a `system_message`-style steering warning
  instead of a deny on first offense
- Default of `softFirstOffense` flips to `true` in both loaders as part of this
  ticket
- Injected orchestrator context text stays the same size (token-efficiency
  constraint from the 2026-11-27 spec)

## Acceptance criteria

- [ ] First same-rule violation in a turn: action proceeds + steering warning naming `coder`/`explore`; second same-rule violation: hard deny with the existing reason
- [ ] Different rules each get their own warn-once (one warned write AND one warned over-cap edit in the same turn)
- [ ] `!direct` prefix, `warn` mode, `off` mode, and steer-unlock behave exactly as before
- [ ] Worker children/subagents remain ungated

## Validation

Extend `orchestrator-delegation.test.ts` and `orchestrator-steering.test.ts` (pi)
and `parent-gate.test.mjs` (Vibe) with warn-then-deny matrices; both suites fully
green: `node --test .pi/extensions/subagent/test/orchestrator-*.test.ts` and
`node --test vibe-plugin/tests/*.test.mjs`. Covers spec R1 / AC1.

## Rules for this work

Same branch as 01 (`delegation-roundtrip-reduction`); do not commit or push unless
asked. LF endings.
