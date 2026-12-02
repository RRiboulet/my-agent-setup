---
status: done
blocked-by: []
---

# 01: Shared TUI visual vocabulary, ANSI sanitizer, and topological wave helpers

**Blocked by:** None (can start immediately)
**Status:** done

## What to build
Introduce a shared, pure presentation module for the subagent TUI so the live widget, main-chat tool cards, plan trees, and inspector overlay speak one consistent visual language:
- Format every run label as `<role>#<4char>` (falling back to `agent#<4char>` when no role is set).
- Provide Braille spinner frame selection for `active` and `starting` states alongside distinct static glyphs and semantic theme colors for `queued`, `waiting`, `stalled`, `interrupted`, `question`, `completed`, `failed`, and `cancelled`.
- Provide an ANSI control-sequence sanitizer that strips non-SGR terminal control sequences (cursor movement, screen clear, OSC/CSI mutations) while preserving SGR color and style sequences.
- Provide a pure topological wave-grouping helper over plan steps and their `dependsOn` edges (assigning each step to `1 + max(dep wave)`, degrading gracefully on missing or cyclic dependencies).

## Scope
- Pure formatting, glyph/spinner, ANSI sanitization, and wave-grouping primitives plus unit tests.
- Leaves existing widget, chat renderer, plan display, and inspector behavior untouched; subsequent tickets wire these primitives into each surface.

## Acceptance criteria
- [x] Run labels format as `<role>#<4char>` when a role is present and `agent#<4char>` when absent, using the first 4 characters of the run ID.
- [x] Spinner frames cycle through `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` for `active` and `starting` states; all other states resolve to distinct static glyphs and semantic theme colors.
- [x] ANSI sanitization strips cursor-movement, erase-display/line, and OSC control sequences while preserving SGR color/style codes and plain text.
- [x] Topological wave grouping partitions independent steps into Wave 1, dependent steps into `1 + max(dependency wave)`, preserves deterministic order within each wave, and does not loop or throw on missing or cyclic dependency references.

## Validation
Run the subagent unit test suite (`node --test`) covering the new pure helpers alongside all existing subagent tests. Covers spec behaviors RB-1, RB-2, RB-10 (wave calculation), and RB-15 (sanitizer primitive).
