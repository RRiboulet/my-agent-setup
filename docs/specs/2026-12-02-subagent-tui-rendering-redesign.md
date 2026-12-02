# Subagent TUI Rendering Redesign

## Objective
Subagent runs, multi-step plans, and live inspection are core to everyday work in `pi`, but the current TUI presentation makes them hard to scan and noisy in the chat transcript:
- The live widget above the editor renders monochrome lines leading with opaque 8-character hex IDs and hard-clips tasks at 60 characters regardless of terminal width.
- Main-chat tool results for `subagent_wait`, `subagent_status`, `subagent_resume`, `subagent_cancel`, and `subagent_interrupt` fall back to raw text dumps full of plumbing paths (`tmux`, `attach`, `child session`, `report`).
- Multi-step plans with `dependsOn` edges appear as flat, uncolored numbered lists rather than showing parallel waves and dependencies.
- The inspector overlay freezes elapsed/tool timers between RPC events, clips the task to one line, truncates expanded tool output at 40 lines, and cannot switch between runs without closing.

This spec defines a cohesive redesign of all four TUI rendering surfaces while keeping plain-text LLM tool payloads stable.

## Current behavior
Observed in `.pi/extensions/subagent/` and its test suite (`node --test .pi/extensions/subagent/test/*.test.ts`):
- **Live widget:** Installed above the editor via `ctx.ui.setWidget(..., { placement: "aboveEditor" })`, capped at 4 rows with a plain-text `+N more` overflow line. Each row is wrapped in a single theme color (`queued`, `starting`, `active`, `interrupted`, and `question` all render entirely in `warning`), leads with an 8-character hex ID, joins fields with `·`, and trims tasks to 60 characters. Ticks every `1000 ms`. Left-clicking a row opens the inspector; there is no global shortcut and `+N more` is not interactive.
- **Main-chat tool rendering:** Only the `subagent` tool defines `renderCall` and `renderResult`, and its `renderResult` ignores `options.expanded`. `subagent_wait`, `subagent_status`, `subagent_resume`, `subagent_cancel`, and `subagent_interrupt` have no custom TUI renderers and display their raw text output inline (including `tmux`, `attach`, `child session`, and `report` paths).
- **Plan / DAG display:** Plan `renderResult` prints flat, uncolored step statuses; `planSummary` lists numbered steps with `waits for …` text. The live widget displays plan steps as flat, ungrouped run rows. `plan.ts` exposes `readyStepIds` and `resolvePlan`, with no topological wave helper.
- **Inspector overlay:** Centered 92%×90% modal with live RPC transcript streaming, `t` (thoughts), `o` (tool output: 6 collapsed / 24 running / 40 expanded, with 60-line captured retention), `s`/Enter (steer), `K`/Ctrl+C (abort), and scroll keys. It has no run switcher, no periodic metadata ticker (elapsed time only updates on RPC events), single-line clipped task header, no jump-to-error/next-tool keys, and no ANSI control-sequence sanitization before wrapping.

## Required behavior

### Shared visual vocabulary
- **RB-1 (Run identifier):** Across the live widget, chat cards, and inspector header, every run is labeled as `<role>#<4char>` (e.g., `explore#947a`, `coder#b31c`), falling back to `agent#<4char>` when no role is set.
- **RB-2 (Status glyphs & motion):** `active` and `starting` runs display an animated Braille spinner (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`). All other states use distinct static glyphs with semantic theme colors: `queued`, `waiting`, `stalled`, `interrupted`, `question`, `completed`, `failed`, `cancelled`.

### Live status widget
- **RB-3 (Compact borderless aligned rows):** The live widget renders borderless rows with aligned columns: `<spinner/glyph> <role#4char>  <activity>  <elapsed>  <task...>`. Only the glyph and role use accent/status colors; activity and elapsed are muted; task text uses default foreground. Turn, token, and cost counters are omitted from the widget strip.
- **RB-4 (Width-aware truncation):** Task previews expand to fill the available terminal width rather than stopping at a fixed 60-character limit, truncating cleanly with `…` at the terminal width boundary.
- **RB-5 (Adaptive ticker cadence):** While at least one `active` or `starting` run is visible, the widget ticks at `200 ms` to drive the spinner smoothly; when no run is active/starting, the ticker reverts to `1000 ms` (or stops when no widget is mounted).
- **RB-6 (Row priority & plan grouping):** Rows are ordered by priority: active/question/stalled first, then failed, then completed (preserving existing widget retention semantics and 4-row cap). Runs belonging to a plan are grouped under a compact plan header row (`Plan #<4char>  <done>/<total> done ...`) with only active, failed, question, or stalled child steps indented beneath it; completed and queued steps are folded into the plan header counts.
- **RB-7 (Widget overflow & keyboard access):** Clicking `+N more` opens a run-picker (`ctx.ui.select`) listing all runs so any hidden run can be opened in the inspector. Pressing the global shortcut `alt+s` opens the inspector immediately on the highest-priority run (active/question/stalled → most recent failed → most recent completed).

### Main-chat tool cards
- **RB-8 (Unified lifecycle tool renderers):** All six lifecycle tools (`subagent`, `subagent_wait`, `subagent_status`, `subagent_resume`, `subagent_cancel`, `subagent_interrupt`) provide custom `renderCall` and `renderResult` components sharing one card renderer.
- **RB-9 (Collapsed vs. expanded chat cards):**
  - When collapsed (`!options.expanded`), each run card shows status glyph, `<role>#<4char>`, elapsed/tokens/turns/cost, and a one-line summary. Plumbing fields (`tmux`, `attach`, `child session`, `report` path) and raw output are hidden.
  - When a run has failed, stalled, or been cancelled, the collapsed card displays up to 2–3 lines of the error/failure reason in error color.
  - When expanded (`options.expanded` via `Ctrl+O`), the card reveals full plumbing details (`tmux`, `attach`, `child session`, `report` path) plus pane/output details.

### Multi-step plans & DAGs
- **RB-10 (Wave-grouped tree in chat):** Plan tool calls and results render a progress header (e.g., `Plan #<4char> · 3/5 done · 1 active · 1 queued`) followed by steps grouped into topological waves with tree connectors (`├─` / `└─`), `← <stepId>` dependency tags, and per-step status glyphs and theme colors.

### Interactive inspector overlay
- **RB-11 (In-overlay run switcher):** Pressing `Tab`/`Shift+Tab` or `[`/`]` cycles between runs without closing the overlay, with a header indicator `[i/N]`. Runs are ordered active/live first, then most recent (matching widget priority). View toggles (`t` thoughts, `o` expanded tools, `p` full task) persist across switches; scroll resets to bottom (follow mode) for live runs and top for settled runs.
- **RB-12 (Live metadata ticker):** While the inspector is open for a live run, a `1 s` timer refreshes elapsed time and active tool duration even when no RPC events arrive.
- **RB-13 (Full task toggle & transcript jump keys):** Pressing `p` toggles between the single-line task subheader and the full wrapped task prompt. Pressing `e` jumps to the next error entry; pressing `n` jumps to the next tool entry.
- **RB-14 (Expanded tool output cap):** Collapsed tool cards remain capped at 6 lines; pressing `o` expands tool output to the full captured output up to a 500-line safety cap (raising captured retention in the transcript accumulator accordingly).
- **RB-15 (ANSI control-sequence sanitization):** Raw child/tool output is sanitized to strip non-SGR terminal control sequences (cursor movement, screen clear, OSC/CSI mutations) while preserving SGR color/style codes before wrapping and framing.

## Non-goals
- Changing the plain-text tool output returned to the LLM (`content: [{ type: "text", ... }]`), report file format, or `pi --attach-subagent` CLI flags.
- Re-introducing the pruned `/subagents` full-screen dashboard.
- Auto-dismissing completed runs from the widget on a timer (existing retention and cleanup lifecycle remain unchanged).
- Adding per-tool-card cursor selection inside the inspector transcript.
- Rendering a live nested terminal emulator (PTY) inside the inspector overlay.

## Constraints
- **LLM payload compatibility:** Plain-text tool results consumed by the model and existing non-TUI tests must remain backward-compatible.
- **TUI safety & width:** Every rendered line in the widget, chat cards, and inspector must fit within the provided render `width` without wrapping artefacts or cursor-escape corruption.
- **Timer hygiene:** Adaptive widget timers and the inspector's `1 s` metadata timer must always be cleaned up on unmount, overlay close, or session shutdown (no leaked intervals).
- **Zero new external dependencies:** Implement using existing `@earendil-works/pi-tui` primitives, `Theme`, and Node built-ins.

## Design decisions
- **Shared TUI formatting & presentation layer:** Extract pure formatting helpers (run label `role#4char`, spinner frame selection, status glyph/color lookup, column alignment, ANSI non-SGR sanitization, and topological wave grouping) so the widget, chat cards, and inspector share one visual vocabulary and can be unit-tested without a terminal.
  - *Rejected alternative:* Duplicating icon/color maps and truncation logic independently across each surface, which caused the current drift between widget, chat results, and inspector.
- **TUI-only boundary via `renderCall` / `renderResult`:** Keep tool execution text payloads intact and move human presentation exclusively into `renderCall` and `renderResult(result, options, theme)` driven by `options.expanded` and structured `details`. Where plan tool `details` omit per-step run records, enrich `details` additively (or resolve from the live run registry) so plan cards can show per-step role, elapsed time, and errors without altering the text payload.
  - *Rejected alternative:* Rewriting plain-text tool summaries directly, which would risk breaking model prompts and existing text-matching tests.
- **Pure topological wave computation:** Add a pure wave-grouping function over plan steps and their `dependsOn` edges (assigning each step to `1 + max(dep wave)`, falling back gracefully if an edge is missing or cyclic) for both chat tree rendering and plan progress summaries.
  - *Rejected alternative:* Rendering a 2D ASCII box-and-arrow graph, which breaks on narrow terminals and complex fan-in graphs.
- **Two-speed widget ticker:** Switch the widget refresh interval between `200 ms` (when any visible run is `active` or `starting`) and `1000 ms` (otherwise) rather than running a constant `200 ms` timer when all runs are idle/settled.
  - *Rejected alternative:* Keeping a fixed `1000 ms` ticker (choppy spinner) or an unconditional `200 ms` ticker (unnecessary redraws when idle).
- **Global shortcut `alt+s` + clickable `+N more`:** Register `alt+s` via `registerShortcut` (verified unused across existing extensions) to jump straight into the inspector on the highest-priority run, while making the widget's `+N more` line a clickable hit target that opens `ctx.ui.select`.
  - *Rejected alternative:* Making `alt+s` always open a picker first (adds an extra keypress in the common 1-active-run case) or using `ctrl+s` (collides with terminal XOFF flow control).
- **Inspector run-switcher via injectable run-list callback:** Give the inspector overlay callbacks to query the ordered list of inspectable runs and switch active subscriptions cleanly on `Tab`/`Shift+Tab`/`[`/`]`, preserving `t`/`o`/`p` view flags and resetting scroll position according to live vs. settled state.
  - *Rejected alternative:* Closing and reopening the overlay on each switch, which causes flicker and drops view toggle state.

## Test seams
Prefer the repository's existing Node test runner seams (`node --test .pi/extensions/subagent/test/*.test.ts`):
1. **Pure rendering & layout unit tests** (extending existing `widget.test.ts`, `status.test.ts`, `plan.test.ts`):
   - `role#4char` formatting, spinner frame progression, aligned width-aware widget rows, plan-group folding, topological wave computation, ANSI control-sequence sanitization, and unified chat card collapsed/expanded rendering.
2. **Lifecycle fake-extension harness** (extending `lifecycle-widget.test.ts`, `lifecycle-plan-status.test.ts`):
   - Adaptive `200 ms` / `1000 ms` ticker switching, widget row priority ordering, `+N more` click opening `ctx.ui.select`, `alt+s` shortcut opening the inspector on the highest-priority run, and `renderCall`/`renderResult` for all six lifecycle tools with `options.expanded: false` vs. `true`.
3. **Inspector & transcript accumulator seam** (extending `live-inspector.test.ts`):
   - `Tab`/`Shift+Tab`/`[`/`]` run switching with toggle persistence and scroll reset, `1 s` metadata ticker cleanup on close, `p` task prompt expansion, `e`/`n` error/tool jump navigation, 500-line expanded tool output cap, and ANSI sanitization in rendered transcript frames.

## Acceptance criteria
- [ ] **RB-1 / RB-2:** Widget rows, chat cards, and inspector header display `<role>#<4char>` (or `agent#<4char>`), animate `active`/`starting` runs with Braille spinner frames, and use distinct static glyphs/colors for all other states.
- [ ] **RB-3 / RB-4 / RB-5:** Widget renders borderless aligned columns using semantic colors (not monochrome lines), fills full terminal width without hard 60-char clipping, and switches between `200 ms` (active) and `1000 ms` (idle) tick rates with clean teardown.
- [ ] **RB-6 / RB-7:** Widget orders rows active/question/stalled → failed → completed, groups plan runs under a plan header with only active/failed/question/stalled children shown, opens a run picker on `+N more` click, and opens the inspector on `alt+s`.
- [ ] **RB-8 / RB-9:** All six lifecycle tools (`subagent`, `subagent_wait`, `subagent_status`, `subagent_resume`, `subagent_cancel`, `subagent_interrupt`) render compact collapsed cards (showing up to 2–3 red error lines on failure) and reveal full plumbing + output when `options.expanded` is true, while LLM text payloads remain unchanged.
- [ ] **RB-10:** Plan calls and results render a progress header and wave-grouped tree (`├─`/`└─`, `← dep`, colored per-step status glyphs).
- [ ] **RB-11 / RB-12 / RB-13 / RB-14 / RB-15:** Inspector supports `Tab`/`Shift+Tab`/`[`/`]` run switching with `[i/N]` header and toggle persistence, runs a `1 s` live metadata ticker cleaned up on close, toggles full task on `p`, jumps to errors/tools on `e`/`n`, expands tool output up to 500 lines on `o`, and strips non-SGR ANSI control sequences before wrapping.

## Verification
1. Automated test suite (run from `/home/dev/.copilot/advanced-harness-engineering`):
   ```bash
   bash .pi/extensions/subagent/test/setup-deps.sh
   node --test .pi/extensions/subagent/test/*.test.ts
   ```
2. Manual interactive terminal smoke test in `pi` (real TUI appearance is not covered by unit tests):
   - Launch 2+ parallel standalone runs and a multi-step plan with `dependsOn`.
   - Confirm borderless aligned widget rows, smooth spinner, width adaptation on terminal resize, grouped plan row, clickable `+N more`, and `alt+s` shortcut.
   - Toggle `Ctrl+O` on `subagent`, `subagent_wait`, and `subagent_status` results to verify collapsed cards vs. expanded plumbing and wave-grouped plan trees.
   - Inside the inspector, verify `Tab`/`[`/`]` switching, live elapsed tick, `p`, `e`, `n`, `o` (large tool output), and clean framing when a child tool emits ANSI escape sequences.

## Open assumptions
- **Terminal `alt+s` compatibility:** Some macOS/tmux/SSH setups require Option-as-Meta for `alt+s` to send `ESC s`. *Risk:* low-medium (click and `/subagent-inspect` remain available). *Confirm:* user on their primary terminal during manual verification.
- **500-line tool output retention memory:** Raising per-entry retained tool output from 60 to 500 lines stays bounded by the 2,000-entry / 5,000-line overall transcript limits, though sessions with many large tool outputs will hit the overall cap sooner. *Risk:* low. *Confirm:* acceptable during implementation review.
- **200 ms active ticker CPU/flicker overhead:** Only active while a run is `active`/`starting` and only redraws the 1–4 line widget strip. *Risk:* low. *Confirm:* manual terminal smoke test under tmux.
