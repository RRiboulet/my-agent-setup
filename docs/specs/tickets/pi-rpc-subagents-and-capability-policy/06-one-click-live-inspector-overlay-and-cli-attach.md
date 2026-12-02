---
status: done
blocked-by: ["04"]
---

# 06: One-click live inspector overlay and stream-backed CLI attach

**Blocked by:** 04 (RPC worker supervision and worker-to-parent UI forwarding)
**Status:** done

## What to build

Clicking any live or settled subagent row in the subagent widget—or invoking a subagent inspect command—opens an in-process floating Pi TUI overlay immediately, even outside tmux and while `subagent_wait` is active. The overlay streams live thoughts, assistant markdown, tool calls, and tool output, supports interactive steering and abort, coordinates focus cleanly with forwarded worker UI prompts, and pairs with `pi --attach-subagent <id>` for CLI inspection.

## Scope

- Wire widget row clicks (for both live and settled runs) and an inspect command to open an in-process floating TUI overlay (`ctx.ui.custom` with `overlay: true`) without requiring an outer tmux session.
- Stream live thoughts, assistant markdown, tool calls, and bash/tool output into the overlay via `tui.requestRender()` from the active RPC stream or persisted child session transcript.
- Support keyboard scrolling, live RPC `steer` input, `abort`, and `Esc` close inside the overlay, remaining responsive during active `subagent_wait` calls.
- Coordinate UI focus cleanly when a forwarded worker `extension_ui_request` dialog arrives while the inspector overlay is open so neither input focus nor `Esc` handling is corrupted.
- Update `pi --attach-subagent <id>` to tail active structured stream logs for live runs or render the persisted child session once settled.

## Acceptance criteria

- [x] Clicking a live or settled widget row or running the inspect command opens the floating `overlay: true` inspector outside tmux and during an active `subagent_wait`.
- [x] The overlay streams live RPC output via `tui.requestRender()` and supports scrolling, live RPC `steer`, `abort`, and `Esc` close.
- [x] Forwarded worker `extension_ui_request` prompts display and return responses cleanly without breaking focus or trapping `Esc` when the inspector overlay is open.
- [x] `pi --attach-subagent <id>` tails active structured stream logs for running workers and renders persisted child transcripts for settled workers.

## Validation

Covers spec R2 and R3 focus coordination (AC2, AC3 focus). Proven by the widget, lifecycle-widget, and panel test suites plus CLI attach verification.
