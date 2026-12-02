---
status: done
blocked-by: ["02", "04"]
---

# 05: Worker capabilities, baseline skills, and turn guardrails

**Blocked by:** 02 (Parent capability policy, host-integrity invariants, and user-only skill locks), 04 (RPC worker supervision and worker-to-parent UI forwarding)
**Status:** done

## What to build

RPC subagent workers enforce the same capability policy and loop-breaker guardrails as the parent session, receive bounded delegated capabilities, auto-mount cache-stable baseline engineering skills per role, and enforce a graceful per-role turn ceiling that steers workers to wrap up before hard abort.

## Scope

- Extend the `subagent` dispatch contract with optional `capabilities[]` and `maxTurns` parameters.
- Load the shared capability policy engine and shared loop-breaker inside RPC workers so host-integrity invariants, repeated-failure loop breaking, and gated capability checks apply identically inside child runs.
- Forward gated worker capability prompts (`git:push`, `gh:write`, `env:deploy`, `system:sudo`) over the RPC UI bridge within the worker's delegated `capabilities[]` allowlist, and surface the deploy pre-flight checklist context on `env:deploy` prompts.
- Auto-mount cache-stable role baseline skills (`coder`: `tdd`, `commit`, `prove-it-works`; `reviewer`: `review-change`; `security-reviewer`: `interrogate`) merged with explicit `skills[]`, while rejecting `disable-model-invocation: true` workflow skills on workers.
- Enforce configurable per-role `maxTurns` (default `30` for `coder`, `20` for `explore`, `research`, and `reviewer`), injecting a graceful wrap-up RPC `steer` at `maxTurns - 3` before issuing a hard RPC `abort` at `maxTurns`.

## Acceptance criteria

- [x] Workers enforce host-integrity blocks and repeated-failure loop-breaking inside the child runtime.
- [x] Workers can only prompt for gated capabilities included in their delegated `capabilities[]` allowlist, forwarding prompts over RPC to the parent UI and including pre-flight checklist context for `env:deploy`.
- [x] Workers auto-mount their fixed-order role baseline skills merged with explicit `skills[]` and reject any `disable-model-invocation: true` skill.
- [x] Reaching `maxTurns - 3` injects an automatic wrap-up RPC `steer`, and reaching `maxTurns` triggers a hard abort with partial progress preserved.

## Validation

Covers spec R7 worker, R8 worker, R9, R10 prompt context, and R11 (AC7–AC11 worker). Proven by orchestrator delegation, orchestrator loop-breaker, and subagent role-tools test suites using the fake-pi RPC runtime.
