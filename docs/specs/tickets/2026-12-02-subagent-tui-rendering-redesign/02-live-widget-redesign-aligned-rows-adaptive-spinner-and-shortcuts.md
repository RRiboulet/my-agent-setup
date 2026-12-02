---
status: done
blocked-by: ["01"]
---

# 02: Live widget redesign — aligned semantic rows, adaptive spinner, plan grouping, and alt+s / +N more access

**Blocked by:** 01
**Status:** done

## What to build
Redesign the above-editor live subagent status widget so active and failed work is scannable at a glance without wasting editor height:
- Render compact borderless aligned columns filling the available terminal width: `<spinner/glyph> <role#4char>  <activity>  <elapsed>  <task...>`, applying color only to the glyph and role accent, muting activity/elapsed, and keeping task text in default foreground with width-aware `…` truncation (removing the fixed 60-character cap and omitting turn/token/cost counters).
- Drive the Braille spinner with an adaptive ticker: `200 ms` while any visible run is `active` or `starting`, reverting to `1000 ms` when none are active, and tearing down cleanly when unmounted or on session shutdown.
- Order widget rows by priority (active/question/stalled → failed → completed) within the 4-row cap, and group runs belonging to a plan under a compact plan header row (`Plan #<4char>  <done>/<total> done ...`) with only active, failed, question, or stalled child steps indented beneath it (folding completed and queued steps into the header counts).
- Make clicking `+N more` open a run-picker listing all runs so hidden runs can be inspected, and register the global `alt+s` shortcut to open the inspector directly on the highest-priority run.

## Scope
- Live widget rendering, adaptive ticker lifecycle, plan-group row projection, `+N more` click handling, and `alt+s` shortcut registration.
- Does not change main-chat tool cards, plan chat trees, or internal inspector overlay features (covered by tickets 03, 04, and 05).

## Acceptance criteria
- [ ] Widget rows render borderless aligned columns using `<role>#<4char>`, semantic per-column colors (not monochrome lines), and width-aware task truncation that expands beyond 60 characters on wide terminals.
- [ ] Active and starting runs animate with Braille spinner frames on a `200 ms` ticker; when no active/starting run remains, the ticker switches back to `1000 ms` and cleans up on unmount/shutdown.
- [ ] Rows sort active/question/stalled → failed → completed; plan runs group under a plan header row showing completed/queued counts while indenting only active, failed, question, or stalled child steps.
- [ ] Clicking a run row opens that run in the inspector; clicking `+N more` opens a run-picker for all runs; pressing `alt+s` opens the inspector on the highest-priority run.

## Validation
Extend the widget pure rendering tests and lifecycle fake-extension widget tests and run the full subagent test suite (`node --test`). Covers spec behaviors RB-1, RB-2, RB-3, RB-4, RB-5, RB-6, and RB-7.
