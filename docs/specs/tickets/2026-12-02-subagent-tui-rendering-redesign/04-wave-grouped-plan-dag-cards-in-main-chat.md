---
status: done
blocked-by: ["01", "03"]
---

# 04: Wave-grouped plan/DAG cards in main chat

**Blocked by:** 01, 03
**Status:** done

## What to build
Upgrade plan call and result cards in the main chat transcript so multi-step dependencies and parallel waves are immediately readable:
- Render a progress header summarizing plan state (for example, `Plan #<4char> · 3/5 done · 1 active · 1 queued`).
- Group plan steps into topological waves using the shared wave helper, displaying `├─` / `└─` tree connectors, `← <stepId>` dependency tags for dependent steps, per-step colored status glyphs, and step role/timing/error metadata.
- Ensure plan results across `subagent`, `subagent_wait`, `subagent_status`, and `subagent_cancel` have access to per-step run metadata (additively in TUI details or via the live run registry) without altering plain-text LLM payloads.
- Support `Ctrl+O` expansion on plan cards to reveal full per-step plumbing details and outputs.

## Scope
- Plan call previews and collapsed/expanded wave-grouped plan result cards plugged into the unified card renderer from ticket 03.
- Does not alter live widget plan grouping (handled in ticket 02) or plain-text `planSummary` output returned to the LLM.

## Acceptance criteria
- [x] Plan `renderCall` and `renderResult` across `subagent`, `subagent_wait`, `subagent_status`, and `subagent_cancel` display a progress header with completed/active/queued/failed counts.
- [x] Steps are grouped by topological wave with `├─`/`└─` connectors, `← <stepId>` dependency tags, and per-step semantic status glyphs and colors.
- [x] Failed or stalled steps highlight their failure reason inline in collapsed view; expanding with `Ctrl+O` reveals full step plumbing and outputs.
- [x] Plain-text plan summaries returned to the LLM remain unchanged.

## Validation
Add pure wave-tree rendering tests and lifecycle plan-status tests asserting collapsed and expanded plan card output across plan tools, then run the full subagent test suite (`node --test`). Covers spec behavior RB-10.
