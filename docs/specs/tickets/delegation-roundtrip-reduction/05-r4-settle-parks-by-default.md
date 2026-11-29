---
status: ready
blocked-by: ["01"]
---

# 05: R4 — settlement parks on live subagent runs by default instead of burning attempts (pi)

**Blocked by:** 01
**Status:** ready

## What to build

With live delegated runs at `agent_before_settle` and no explicit
`block.waitForSubagents`, the default becomes `true`: the settlement gate parks
cleanly without spending a `settleAttemptCap` attempt and wakes the parent via the
existing resume mechanism when the last live run settles. Explicit
`waitForSubagents: false` preserves today's blocking behavior (block up to the cap
with `subagent_wait`/`subagent_status` guidance naming live run IDs). `warn` mode
and `!direct` keep their notify-only behavior; aborted/non-completed settlements
never block or wake; a successful `git commit` still clears dirty state.

## Scope

- pi only: the settlement gate's live-worker branch in the orchestrator gate and
  its park/wake lifecycle; `block.waitForSubagents` default flips to `true` in
  the default delegation/gate config layering added by ticket 01
- Vibe has no subagent-run tracking (parity note in the Vibe docs); its settle
  hook keeps running `verification.command` only
- No change to the tests gate, code-review gate, or `settleAttemptCap` itself

## Acceptance criteria

- [ ] Default config + a live child at settle: parks, spends no attempt, wakes on the last `run-settled`
- [ ] `waitForSubagents: false` keeps the old block-up-to-cap behavior with run-ID guidance
- [ ] `warn` mode and `!direct` still only notify about live workers
- [ ] Aborted/non-completed settlements never block or wake; commit still clears dirty state

## Validation

Extend `orchestrator-gate.test.ts` and `orchestrator-park-lifecycle.test.ts` with
default-park and explicit-false cases; full pi orchestrator suites green:
`node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts`. Covers
spec R4 / AC4.

## Rules for this work

Same branch (`delegation-roundtrip-reduction`); do not commit or push unless asked.
LF endings.
