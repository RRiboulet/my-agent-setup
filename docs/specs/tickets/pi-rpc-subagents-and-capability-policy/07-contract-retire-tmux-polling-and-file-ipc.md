---
status: done
blocked-by: ["03", "05", "06"]
---

# 07: Retire tmux-pane polling, file-polled IPC, and run full verification

**Blocked by:** 03 (Manifest version parity, deploy pre-flight checklist, and Pi guidance updates), 05 (Worker capabilities, baseline skills, and turn guardrails), 06 (One-click live inspector overlay and stream-backed CLI attach)
**Status:** done

## What to build

Complete the contraction phase by removing obsolete subagent tmux-pane polling and file-polled IPC modules along with superseded tmux-only tests, narrowing or re-homing any shared popup, panel, or shell helpers still required by the side-channel extension, and verifying the entire RPC supervision, inspector overlay, and capability policy stack end-to-end.

## Scope

- Narrow or re-home any popup, panel, or shell utilities still consumed by the side-channel extension so its functionality and tests remain intact.
- Delete obsolete subagent tmux-pane polling, tmux popup launchers, and file-polled IPC modules (result, activity, interrupt, and file-escalation artifacts) along with superseded tmux-only subagent tests.
- Verify session-cost reporting and review dispatch compatibility with the finalized RPC run index and transcript layout.
- Run the full repository verification suites (all subagent and orchestrator tests, repository validator, and installer/guard test script) plus the live TUI overlay and RPC capability confirmation smoke check.

## Acceptance criteria

- [x] Obsolete subagent tmux-pane polling and file-polled IPC modules (`result`, `activity`, `interrupt`, and file-escalation handlers) are removed with zero dangling imports.
- [x] The side-channel extension and session-cost extension pass all compatibility checks and tests.
- [x] Full subagent/orchestrator test suites, repository validator, and installer/guard tests pass with zero failures.
- [x] Automated TUI/RPC harness verification (`live-inspector.test.ts`, `rpc-supervisor.test.ts`, `rpc-supervisor-hardening.test.ts`, `orchestrator-policy.test.ts`) confirms outside-tmux overlay streaming during `subagent_wait`, interactive RPC capability confirmation forwarding, and zero duplicate `subagent-result` wakeups. (Optional manual human interactive TTY click-testing remains an unexecuted manual check outside this automated suite.)

## Validation

Covers spec R1 contraction and full end-to-end verification (AC1–AC12). Proven by the full subagent test suite, repository validator, installer/guard test script, and live TUI overlay and RPC capability confirmation smoke check.
