# Session Cost Status Extension

## Objective

Show the overall cost of a Pi session—main agent plus all tmux subagents—in Pi's bottom bar alongside the built-in stats (cache hit rate, context size, and main-agent cost). Today, subagent spend is invisible in the UI because subagents execute in separate child Pi processes, yet subagents account for the majority of session spend (for example, in recent workspace sessions: $31.49 subagent spend vs. $6.92 main-agent spend across 12 sessions and 105 runs).

## Current behavior

- Pi's built-in `FooterComponent` renders three lines:
  1. Current working directory, git branch, and session name.
  2. Token counts, cache hit rate (`CH%`), main-agent `$cost`, context %, and active model/thinking level.
  3. Extension statuses registered via `ctx.ui.setStatus(key, text)`.
- Main-agent cost in the built-in footer sums usage across assistant messages, `toolResult` messages carrying `usage`, `branch_summary` / `compaction` entries, and `usage` entries returned by `ctx.sessionManager.getEntries()`.
- Tmux subagents persist per-session run records in `<agentDir>/tmux-subagents/<sessionId>/runs.json`, with `usage` populated on settlement and `sessionFile` + `usageFromLine` tracking the child transcript. Nothing currently aggregates per-session subagent cost or combined session cost into Pi's footer.

## Required behavior

1. **R1 — Inline footer stats-line UI in TUI mode with non-TUI status fallback.**
   - In TUI mode (`ctx.hasUI && ctx.mode === "tui"` when `ctx.ui.setFooter` is available), install a custom footer via `ctx.ui.setFooter(...)` that renders Pi's 2-to-3 line footer layout and places the combined session cost (`Σ$...`) inline on line 2 right next to the main-agent `$cost` (e.g., `↑158k ↓23k R970k CH96.1% $0.972 Σ$4.55 7.7%/1.0M`), without adding a line 3 status entry for `session-cost`. Any other extensions' statuses from `footerData.getExtensionStatuses()` continue to render on line 3 sorted alphabetically.
   - In non-TUI modes with UI (such as RPC mode where `setFooter` is unavailable), fall back to `ctx.ui.setStatus("session-cost", text)`.
2. **R2 — Compact formatting and deterministic currency rules.**
   - Inline TUI line 2 renders `Σ<formatCurrency(mainCost + subagentCost)>` immediately after `$<mainCost.toFixed(3)>` whenever `mainCost > 0 || subagentCost > 0 || runCount > 0`. Line 1 renders formatted cwd (`~` for home), optional ` (branch)`, and optional ` • sessionName`; line 2 right side aligns model id, optional thinking level (when `model.reasoning`), and optional `(<provider>) ` prefix when `availableProviderCount > 1` and it fits.
   - Non-TUI fallback renders a single-line status string with no newlines or tabs:
     - When one or more subagent runs exist for the session: e.g. `Total $4.55 (main $0.810 + sub $3.74 · 9 runs)` (using singular `1 run` when count is 1).
     - When no subagent runs exist for the session: e.g. `Total $0.100`.
   - Deterministic currency rule: format amounts strictly below `$1.00` with 3 decimal places (`$0.810`, `$0.100`, `$0.000`, matching Pi footer sub-dollar precision) and amounts at or above `$1.00` with 2 decimal places (`$4.55`, `$3.74`). Strip any control characters/newlines/tabs in single-line status outputs.
3. **R3 — Main-agent usage and cost parity.** Compute main-agent usage (`input`, `output`, `cacheRead`, `cacheWrite`, `cost`, `latestCacheHitRate`) from `ctx.sessionManager.getEntries()` using the same entry categories as Pi's built-in footer (assistant messages, `toolResult` messages with `usage`, `branch_summary` / `compaction` entries, and `usage` entries) so line 2 stats and `main` match the built-in footer.
4. **R4 — Per-session subagent cost with live updates, deduplication, and resilience.** Compute subagent cost for the active session from `<agentDir>/tmux-subagents/<sessionId>/runs.json` (where `<agentDir>` respects `PI_CODING_AGENT_DIR` or Pi's default agent directory):
   - Use recorded `run.usage.cost` for settled runs when present and numeric.
   - For still-running runs (or runs where `usage` is `null` or missing), discover standalone `<runDir>/session/*.jsonl` when `sessionFile` is not yet populated and read incremental usage from the child JSONL transcript starting at `usageFromLine` (defaulting to `0` when absent) so live spend updates while subagents work.
   - Deduplicate resumed or forked runs sharing the same `sessionFile` (respecting `usageFromLine` line ranges) so no child spend is double-counted across multiple run records pointing at the same transcript.
   - Tolerate missing, empty, corrupt, or partially-written `runs.json` or child JSONL files/lines gracefully: never throw, never surface errors into the chat, and treat unreadable entries as `0`.
5. **R5 — Automatic lifecycle and settlement refresh.** Refresh automatically on:
   - `session_start` (covering startup, reload, new, resume, and fork),
   - `turn_end`,
   - `tool_execution_end`,
   - `agent_settled`,
   - `session_compact`,
   - `model_select`, `thinking_level_select`, and `footerData.onBranchChange(...)` (triggering immediate `tui.requestRender()` in TUI mode),
   - subagent lifecycle changes via the shared orchestration event bus (`orchestrator:run-started`, `orchestrator:runs-snapshot`, `orchestrator:run-settled`) when available, plus a lightweight refresh while subagent runs are actively running (with a short grace window after `run-started`/`runs-snapshot` before `runs.json` is written).
   - Restore the built-in footer via `ctx.ui.setFooter(undefined)` (or clear `ctx.ui.setStatus("session-cost", undefined)` in non-TUI fallback) and stop any active refresh handle on `session_shutdown`.
6. **R6 — UI guard and factory side-effect hygiene.** Guard all UI updates with `ctx.hasUI` (strict no-op when `ctx.hasUI` is false). Never start timers, file watchers, or I/O inside the extension factory; only initialize state and timers inside `session_start` and tear them down in `session_shutdown`.
7. **R7 — Package registration and changelog.** Register the new extension in `package.json` under `pi.extensions` and document it in `CHANGELOG.md` under `## Unreleased` so it loads automatically via the `advanced-harness-engineering` package and passes manifest, ESM load, and changelog structure tests.

## Non-goals

- Modifying Pi core or changing how the subagent extension executes runs or persists `runs.json`.
- Backfilling estimated costs for pre-pricing (`$0.00`) historical sessions.
- Building cross-session or multi-session global spend dashboards.

## Constraints

- Boundary isolation: no direct imports from `.pi/extensions/subagent/` internals (preserve the one-home-per-extension boundary). Read the persisted `runs.json` and child JSONL contract directly, and optionally subscribe to the shared orchestration event bus in `.pi/extensions/orchestrator/events.ts`.
- Refresh performance: keep each refresh cheap by caching parsed child JSONL totals keyed by file path, starting offset, and file `mtime`/`size` so settled or unchanged transcripts are not re-parsed on every turn.
- Single-line sanitized status text: Pi's footer strips newlines/tabs and truncates to terminal width, so status output must remain concise and single-line.
- Runtime convention: Node executes `.ts` directly with no build or typecheck step (`tsconfig.json`/`tsc` intentionally absent); follow existing extension layout and export conventions in `advanced-harness-engineering`.

## Design decisions

- **Inline stats-line placement in TUI via `setFooter` with non-TUI `setStatus` fallback.** Rendering via `ctx.ui.setFooter(...)` in TUI mode keeps combined spend (`Σ$...`) right beside main-agent `$cost` on line 2 without burning a dedicated third line, while preserving any other extensions' line-3 statuses (`footerData.getExtensionStatuses()`). Non-TUI UI modes (such as RPC) that lack custom footers fall back cleanly to `ctx.ui.setStatus("session-cost", ...)`.
- **Reading persisted subagent records and tailing child transcripts over tool-result aggregation.** Attaching cost to subagent tool results was rejected because subagent dispatch is non-blocking—total spend is unknown when a run starts—and callers may skip waiting, wait multiple times on the same run, or interrupt a run before completion. Reading the persisted per-session runs store captures settled totals directly and lets in-flight runs report live incremental spend from their child transcripts.
- **Offset-aware deduplication for shared transcripts.** Resumed or forked subagents can reference the same underlying child transcript with distinct starting line offsets. Counting usage per unique transcript interval (keyed by transcript path and non-overlapping line ranges derived from each run's starting offset) prevents double-counting without losing incremental spend added after a resume.
- **Stat-cached live tailing and bounded refresh.** Settled runs with recorded usage require no transcript I/O. For live runs lacking settled usage, caching parsed transcript usage by file path, starting offset, modification time, and byte size avoids redundant JSONL parsing when a file has not grown. Pairing event-driven refreshes (turn, tool, settlement, and orchestration bus events) with a lightweight poll active only while live subagent runs exist keeps the display current during long child runs without background work when idle.

## Test seams

- **Primary seam (extension lifecycle harness):** Add a `setStatus` recorder to `.pi/extensions/subagent/test/lifecycle-harness.ts` (matching `statuses` in `.pi/extensions/subagent/test/fake-pi.ts`, and adding `getEntries()` support where needed) to drive the real extension factory against synthetic session entries and temporary `PI_CODING_AGENT_DIR` fixtures containing `runs.json` and child JSONL transcripts. Verify `session_start` (startup/reload/new/resume/fork), `turn_end`, `tool_execution_end`, `agent_settled`, `session_compact`, orchestration event bus triggers, `hasUI: false` no-op behavior, and `session_shutdown` cleanup.
- **Unit seam (pure aggregation & formatting):** Test the pure cost-calculation and formatting module directly for main-entry summing across all four entry categories, settled + live subagent summing, resumed/forked run deduplication across overlapping `usageFromLine` ranges, corrupt/missing/truncated `runs.json` and JSONL resilience, and deterministic currency formatting edge cases.
- **Package and contract seam:** Run the existing `package-manifest.test.ts`, `extension-load.test.ts`, and `changelog-structure.test.ts` suites to verify `package.json` registration, strict ESM import with zero factory-time timers/side effects, and valid `CHANGELOG.md` structure.

## Acceptance criteria

- [ ] **AC1 (R1):** With `ctx.hasUI === true` and `ctx.mode === "tui"`, the extension installs a custom footer via `ctx.ui.setFooter(...)` placing `Σ$...` inline on line 2 right next to `$main` without calling `ctx.ui.setStatus("session-cost", ...)`, while non-TUI modes fall back to `ctx.ui.setStatus("session-cost", text)`.
- [ ] **AC2 (R2):** TUI footer matches Pi's built-in 2-to-3 line layout (dimmed cwd/branch/session line, stats line with inline `$main Σ$total` and context/model/thinking alignment, optional sorted line 3 for other extension statuses); non-TUI fallback matches `Total $X.XX` / `Total $X.XX (main $... + sub $... · N runs)` with deterministic 3-decimal sub-dollar and 2-decimal `>= $1.00` formatting.
- [ ] **AC3 (R3):** Main-agent usage and cost sum assistant messages, `toolResult` messages with `usage`, `branch_summary`/`compaction` entries, and `usage` entries from `ctx.sessionManager.getEntries()` and match Pi's built-in footer calculation on synthetic sessions.
- [ ] **AC4 (R4):** Subagent cost reads `<agentDir>/tmux-subagents/<sessionId>/runs.json`, uses `run.usage.cost` for settled runs, reads incremental child JSONL usage from `usageFromLine` for live/unsettled runs (including standalone session-dir discovery), deduplicates resumed/forked runs sharing a `sessionFile`, and returns `0` cleanly on missing, empty, or corrupt files.
- [ ] **AC5 (R5):** Footer/status refreshes on `session_start`, `turn_end`, `tool_execution_end`, `agent_settled`, `session_compact`, `model_select`, `thinking_level_select`, `footerData.onBranchChange`, and orchestration run events, updates while live runs grow, and restores `setFooter(undefined)` (or clears `setStatus` in non-TUI mode) on `session_shutdown`.
- [ ] **AC6 (R6):** All UI calls are no-ops when `ctx.hasUI === false`, and invoking the extension factory starts no timers, intervals, or file watchers before `session_start` (nor leaves any alive after `session_shutdown`).
- [ ] **AC7 (R7):** The extension entry point is listed in `package.json` (`pi.extensions`), documented under `## Unreleased` in `CHANGELOG.md`, and passes `package-manifest.test.ts`, `extension-load.test.ts`, and `changelog-structure.test.ts`.

## Verification

- New unit & lifecycle tests for the extension:
  - `node --test .pi/extensions/subagent/test/session-cost*.test.ts`
- Package, load, and changelog contract checks:
  - `node --test .pi/extensions/subagent/test/package-manifest.test.ts`
  - `node --test .pi/extensions/subagent/test/extension-load.test.ts`
  - `node --test .pi/extensions/subagent/test/changelog-structure.test.ts`
- Full repo verification suites:
  - `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts`
  - `python3 scripts/validate.py`
  - `bash scripts/test.sh`
- Manual TUI smoke check:
  - Run `/reload` in an active Pi TUI session, confirm footer line 2 displays the combined `Σ$...` inline next to the main-agent `$cost` without adding a line 3 status entry for `session-cost`, dispatch a subagent, observe live cost updates while running and final settled cost on completion, and verify `/new` or session switch updates the session's cost cleanly.

## Open assumptions

- **Formatting precision and zero-cost visibility:** Spec assumes 3 decimals below `$1.00` and 2 decimals at or above `$1.00`, and assumes showing `Total $0.000` on a fresh session rather than hiding the status when cost is zero. Risk: low — owner confirms before or during implementation.
- **Active-run polling cadence:** Spec assumes a lightweight periodic refresh (for example every few seconds) only while at least one subagent run is live (`queued`/`running`), complementing event-driven refreshes on `turn_end`, `tool_execution_end`, and `orchestrator:run-settled`; an alternative is event-driven refresh only. Risk: low — owner confirms preference.
- **Run count label scope:** Spec assumes `N runs` counts all non-duplicate subagent runs recorded in the session's `runs.json` (including active and settled runs, singular `1 run` / plural `N runs`). Risk: low — owner confirms if failed/cancelled zero-cost runs should be excluded or kept.
