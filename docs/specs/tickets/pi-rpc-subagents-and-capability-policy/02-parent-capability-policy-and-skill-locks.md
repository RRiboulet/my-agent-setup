---
status: done
blocked-by: []
---

# 02: Parent capability policy, host-integrity invariants, and user-only skill locks

**Blocked by:** None (can start immediately)
**Status:** done

## What to build

A shared capability and host-integrity policy engine enforces runtime boundaries deterministically in the parent session across direct tool calls and nested codemode invocations. User-only workflow skills remain locked until the user explicitly invokes them, world-writable socket or device permission mutations are hard-blocked with safe remediation hints, and privileged external capabilities require explicit interactive UI confirmation (or fail closed when headless).

## Scope

- Implement a shared capability and host-integrity policy module usable by both the orchestrator extension and future worker runtimes without circular extension imports.
- Wire the policy engine into the parent session `input` and `tool_call` hooks, inspecting both direct tool invocations (such as read, search, edit, and bash) and nested codemode tool calls.
- Lock skills marked `disable-model-invocation: true` at runtime: block reading or searching those skill definitions until an explicit user slash-command invocation is observed in the `input` hook for the active session, returning a block message instructing the model to suggest the command to the user.
- Hard-block world-writable socket or device permission mutations (such as `chmod 666`, `chmod 777`, or `o+w` targeting the Docker socket or runtime directories) and destructive host mutations, returning safe group-based remediation hints unless bypassed by an audited one-shot `orchestrator_override`.
- Gate `git:push`, `gh:write`, `env:deploy`, and `system:sudo` behind deterministic interactive UI prompts (`Allow once`, `Allow for session`, `Deny`) when UI is available—surfacing the read-only deployment pre-flight checklist context on `env:deploy` prompts—and failing closed in headless sessions unless pre-authorized via `PI_ALLOW_CAPABILITIES`, with zero regex inference from natural-language chat text.

## Acceptance criteria

- [x] Reading or searching a `disable-model-invocation: true` skill via direct tools or nested codemode calls is blocked with a user-suggestion message until unlocked by an explicit user command in `input`.
- [x] `chmod 666`, `chmod 777`, or `o+w` against the Docker socket or runtime directories is hard-blocked with a safe group remediation hint unless an audited one-shot `orchestrator_override` is active.
- [x] `git:push`, `gh:write`, `env:deploy`, and `system:sudo` trigger an interactive UI prompt (`Allow once`, `Allow for session`, `Deny`) when `ctx.hasUI` is true (including deployment pre-flight checklist context on `env:deploy` prompts), and never infer consent from user chat text.
- [x] When `!ctx.hasUI`, all four gated capabilities fail closed unless explicitly permitted by `PI_ALLOW_CAPABILITIES`.
- [x] Policy checks apply identically to direct tool calls and nested codemode tool calls.

## Validation

Covers spec R6, R7, the parent half of R8, and the shared `env:deploy` prompt context of R10 (AC6, AC7, parent AC8, and prompt AC10). Proven by the orchestrator delegation and policy test suites covering direct and nested codemode tool interception, skill locks, host-integrity blocks, `orchestrator_override`, UI prompt choices, and headless `PI_ALLOW_CAPABILITIES` behavior.
