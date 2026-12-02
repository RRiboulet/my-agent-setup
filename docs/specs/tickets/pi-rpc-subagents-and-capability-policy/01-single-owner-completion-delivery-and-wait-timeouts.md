---
status: done
blocked-by: []
---

# 01: Single-owner completion delivery and informative wait timeouts

**Blocked by:** None (can start immediately)
**Status:** done

## What to build

Subagent completion notifications have a single deterministic owner so waiting callers never receive duplicate post-wait wakeups, and long-running waits surface live progress and continuation guidance when a timeout is reached. Each run tracks a monotonic delivery state (`unconsumed`, then `wait_claimed`, then `consumed`) so that waiting claims runs before settlement, status inspection marks completed runs consumed, and follow-up push notifications only fire for unawaited fire-and-forget runs.

## Scope

- Introduce a monotonic per-run delivery state (`unconsumed` -> `wait_claimed` -> `consumed`) in the subagent lifecycle state machine.
- Synchronously claim targeted runs and plans when `subagent_wait` begins so push completion notifications are suppressed for claimed runs.
- Restrict `deliverAs: "followUp"` completion messages to unawaited fire-and-forget runs, cancelling or dropping any queued notification if the run transitions to `wait_claimed` or `consumed` via `subagent_wait` or `subagent_status` before flushing.
- Preserve configurable `timeoutMs` values above `600_000` on `subagent_wait` for long builds and deployments.
- Enrich `subagent_wait` timeout responses for still-running workers with elapsed wait time, live turn and tool phase metadata, and an explicit continuation hint advising callers to pass a higher `timeoutMs`.

## Acceptance criteria

- [x] Targeted runs and plans are synchronously marked `wait_claimed` when `subagent_wait` starts and transition to `consumed` upon return without dispatching `subagent-result` follow-up wakeups.
- [x] Calling `subagent_status` on a settled unconsumed run transitions its delivery state to `consumed` and cancels any pending fire-and-forget follow-up notification.
- [x] Unawaited fire-and-forget runs still deliver exactly one `deliverAs: "followUp"` completion message when they settle unconsumed.
- [x] Passing `timeoutMs` greater than `600_000` to `subagent_wait` is accepted and honored without clamping to the default timeout.
- [x] Timing out on a still-running worker returns elapsed time, current turn and tool phase state, and explicit guidance to continue waiting with a higher `timeoutMs`.

## Validation

Covers spec R4 and R5 (AC4, AC5). Proven by the subagent wait and lifecycle result test suites (exercising `subagent_wait`, `subagent_status`, fire-and-forget delivery state transitions, and `timeoutMs` continuation responses).
