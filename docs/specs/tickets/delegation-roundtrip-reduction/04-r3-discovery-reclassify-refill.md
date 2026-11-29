---
status: ready
blocked-by: ["01"]
---

# 04: R3 — discovery budget refills once per turn on task reclassification (pi)

**Blocked by:** 01
**Status:** ready

## What to build

Today the user prompt is classified once per turn (`security` 2 / `implement` 4 /
`quick-fix` 4 / `debug` 5 / `review` 5 / `qa` 8 discovery calls) and that budget
is fixed for the whole turn, so a quick-fix that turns into a debug burns out
mid-task and forces an `explore` hand-off late. When the turn is reclassified
mid-turn (task-shape change signal in the delegation runtime), the discovery count
resets once per turn to the new mode's budget. Exceeding the final budget still
blocks with the existing `explore` routing message. Default
`discoveryReclassifyRefill` flips to `true` in pi's loader.

## Scope

- pi only: the turn classification in the delegation runtime gains a reclassify
  trigger and a once-per-turn refill flag in turn state; the discovery-budget
  denial path is unchanged
- Vibe has no discovery-budget feature (parity note only — document in the Vibe
  docs that discovery budgets are pi-only)
- No change to the budgets themselves or to the classification of the initial
  prompt

## Acceptance criteria

- [ ] A turn classified `implement` that is reclassified `debug` gets one refill to the debug budget; a second reclassification in the same turn does not refill
- [ ] After the refill is spent, exceeding the budget blocks and routes to `explore` exactly as today
- [ ] `discoveryReclassifyRefill: false` restores the fixed-budget behavior
- [ ] Budgets reset per user prompt as before

## Validation

Extend `orchestrator-delegation-runtime.test.ts` with reclassify/refill cases;
`node --test .pi/extensions/subagent/test/orchestrator-delegation-runtime.test.ts`
green alongside the rest of the orchestrator suites. Covers spec R3 / AC3.

## Rules for this work

Same branch (`delegation-roundtrip-reduction`); do not commit or push unless asked.
LF endings.
