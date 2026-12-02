---
status: done
blocked-by: ["01"]
---

# 05: Inspector overlay upgrades — run switcher, live ticker, task/jump keys, 500-line output, and ANSI safety

**Blocked by:** 01
**Status:** done

## What to build
Upgrade the interactive subagent inspector overlay so monitoring live runs and diagnosing failures is fast and reliable without leaving the modal:
- Add an in-overlay run switcher (`Tab`/`Shift+Tab` and `[`/`]`) with a `[i/N]` counter in the header (using `<role>#<4char>` and animated spinner for live runs). Order runs active/live first then most recent (matching widget priority); preserve `t` (thoughts), `o` (expanded tools), and `p` (full task) toggles across switches while resetting scroll to bottom (follow) for live runs and top for settled runs.
- Run a `1 s` metadata ticker while inspecting a live run so elapsed time and active tool duration stay current between RPC events, cleaning up the timer reliably on overlay close or run switch.
- Add `p` to toggle between the single-line task subheader and the full wrapped task prompt, plus `e` (jump to next error entry) and `n` (jump to next tool entry) navigation keys, advertised cleanly in the footer.
- Keep collapsed tool output at 6 lines, raise `o` expanded tool output to the full captured output up to a 500-line safety cap, and raise per-entry captured retention in the transcript accumulator to match (within existing overall transcript caps).
- Sanitize child/tool output through the shared non-SGR ANSI control-sequence sanitizer before wrapping and framing.

## Scope
- Inspector overlay rendering, input handling, run-switching callbacks, live metadata timer, transcript accumulator per-entry output cap, and ANSI sanitization.
- Does not change live widget layout or main-chat tool cards (covered by tickets 02, 03, and 04).

## Acceptance criteria
- [ ] `Tab`/`Shift+Tab` and `[`/`]` switch between runs in active-first order, updating the `[i/N]` header, preserving `t`/`o`/`p` toggles, and resetting scroll to bottom for live runs or top for settled runs.
- [ ] Live runs update elapsed and active-tool durations on a `1 s` ticker without needing RPC events; closing the overlay clears the timer cleanly.
- [ ] `p` toggles full wrapped task prompt visibility; `e` jumps scroll to the next error entry and `n` jumps to the next tool entry.
- [ ] Collapsed tool cards stay capped at 6 lines; pressing `o` expands tool output up to 500 lines from retained output.
- [ ] Non-SGR ANSI control sequences emitted by child tools are stripped before wrapping while SGR colors remain intact and frame borders never corrupt.

## Validation
Extend the live-inspector and transcript accumulator test suite to cover run switching, ticker cleanup, `p`/`e`/`n` keys, 500-line expansion, and ANSI control-sequence sanitization, then run the full subagent test suite (`node --test`). Covers spec behaviors RB-1, RB-2, RB-11, RB-12, RB-13, RB-14, and RB-15.
