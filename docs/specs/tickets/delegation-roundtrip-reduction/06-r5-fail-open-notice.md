---
status: ready
blocked-by: []
---

# 06: R5 — a failing guardrail hook emits one session-level degradation notice, still failing open (Vibe)

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

All nine delegation hooks are non-strict scripts: a hook error lets the gated
action proceed (fail-open), but today nobody notices enforcement silently degraded.
When a guardrail hook (parent gate, loop breaker, reserve lock, commit gate,
settle verify) hits an internal error and fails open, it records a one-time
per-session degradation notice in its `PLUGIN_DATA` state and surfaces it once
(e.g. a warning in the hook's structured response / session notice), while the
action still proceeds. Fail-open safety itself is unchanged — nothing ever denies
because a hook crashed.

## Scope

- Vibe only: the plugin's hook scripts and their state lib; a shared "record and
  emit once per session" helper for hook errors, used by the guardrail hooks
- pi needs no equivalent ticket: its config loader already collects `warnings`,
  and extension errors surface through pi's own machinery
- No new config key, no new hook; loop breaker / locks / commit gate behavior
  otherwise untouched

## Acceptance criteria

- [ ] A guardrail hook that throws still lets the action proceed (fail-open preserved) AND produces exactly one session-level notice
- [ ] A healthy hook run produces no notice
- [ ] The notice names which guardrail degraded (parent gate / loop breaker / reserve lock / commit gate / settle verify)

## Validation

Add a hook-error case to `parent-gate.test.mjs` (and one other guardrail suite,
e.g. `delegation-loop-breaker.test.mjs`) asserting both the fail-open allow and
the once-only notice; `node --test vibe-plugin/tests/*.test.mjs` fully green,
including `live-smoke.test.mjs`. Covers spec R5 / AC5.

## Rules for this work

Same branch (`delegation-roundtrip-reduction`); do not commit or push unless asked.
LF endings.
