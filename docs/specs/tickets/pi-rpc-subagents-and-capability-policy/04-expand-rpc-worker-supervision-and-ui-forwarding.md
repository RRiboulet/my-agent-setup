---
status: done
blocked-by: ["01"]
---

# 04: RPC worker supervision and worker-to-parent UI forwarding

**Blocked by:** 01 (Single-owner completion delivery and informative wait timeouts)
**Status:** done

## What to build

Subagent workers run as supervised `pi --mode rpc` subprocesses where structured settlement events and OS exit codes own lifecycle truth, live runs are controlled over structured RPC commands, and worker UI confirmation requests bridge over RPC to the parent UI context. During this expansion phase, shared panel, popup, and shell helpers required by the side-channel extension and legacy test harness compatibility shims remain intact so all existing suites stay green.

## Scope

- Build the RPC subprocess worker supervisor launching workers with `pi --mode rpc`, consuming structured JSONL event streams, and treating `agent_settled` events plus OS process exit codes as authoritative lifecycle truth.
- Route `steer`, `follow_up`, and `abort` control operations through structured RPC commands instead of tmux key injection or interrupt files.
- Persist session-cost-compatible run index records alongside structured stream logs and child session transcripts.
- Bridge worker `extension_ui_request` messages over RPC to the parent `ExtensionUIContext` and return matching `extension_ui_response` payloads (failing closed when the parent has no UI).
- Preserve shared panel, popup, and shell utilities consumed by the side-channel extension and keep legacy test harness shims operational until contraction in ticket 07.

## Acceptance criteria

- [x] Workers spawn via `pi --mode rpc` and settle deterministically from `agent_settled` events and OS process exit codes without relying on tmux pane liveness probes.
- [x] Live RPC `steer`, `follow_up`, and `abort` commands control active worker runs.
- [x] Persisted run records and child session transcripts remain readable by the session-cost extension.
- [x] Worker `extension_ui_request` messages forward to the parent UI context and return corresponding `extension_ui_response` payloads, failing closed when `!ctx.hasUI`.
- [x] Existing side-channel extension tests and subagent test suites remain green throughout the expansion step.

## Validation

Covers spec R1 expansion and R3 transport (AC1 expand, AC3 transport). Proven by the extended fake-pi RPC lifecycle harness, subagent wait and lifecycle tests, extension load checks, and panel/side-channel test suites.
