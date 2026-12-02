---
status: done
blocked-by: ["01"]
---

# 03: Unified main-chat tool cards with collapsed summaries, inline failure context, and Ctrl+O plumbing expansion

**Blocked by:** 01
**Status:** done

## What to build
Replace raw plumbing text dumps in the main chat transcript with one unified, compact-by-default TUI card renderer shared across all six lifecycle tools (`subagent`, `subagent_wait`, `subagent_status`, `subagent_resume`, `subagent_cancel`, `subagent_interrupt`):
- Provide clean `renderCall` previews using role/target labels and concise task/action summaries.
- Provide `renderResult` cards that respect the TUI `expanded` toggle (`Ctrl+O`):
  - Collapsed (default): status glyph, `<role>#<4char>`, elapsed/tokens/turns/cost metrics, and a one-line summary; hides `tmux`, `attach`, `child session`, `report` path, and raw output.
  - Failed, stalled, or cancelled runs in collapsed view: display up to 2–3 lines of the error/failure reason in error color so failures are immediately actionable.
  - Expanded (`Ctrl+O`): reveal full plumbing paths (`tmux`, `attach`, `child session`, `report`) plus pane and output details.
- Keep the plain-text tool output returned to the LLM completely unchanged.

## Scope
- Shared chat card renderer and `renderCall`/`renderResult` wiring for single-run and list outputs across all six lifecycle tools.
- Multi-step plan/DAG tree cards in main chat are completed in ticket 04 (keep existing plan summary fallback intact until 04 lands).

## Acceptance criteria
- [ ] All six lifecycle tools define custom `renderCall` and `renderResult` hooks backed by the shared card renderer.
- [ ] Collapsed single-run and multi-run cards display glyph, `<role>#<4char>`, elapsed/tokens/turns/cost, and one-line summary without printing `tmux`, `attach`, `child session`, or `report` paths.
- [ ] Collapsed failed, stalled, or cancelled cards display up to 2–3 lines of error text in error theme color.
- [ ] Expanded cards (`options.expanded === true`) reveal full plumbing details and captured pane/output.
- [ ] Plain-text LLM tool payloads and all existing non-TUI tool assertions remain unchanged.

## Validation
Add unit tests for the unified card renderer (collapsed, failed/stalled, and expanded states) and lifecycle extension harness tests invoking `renderCall`/`renderResult` across all six tools, then run the full subagent test suite (`node --test`). Covers spec behaviors RB-1, RB-2, RB-8, and RB-9.
