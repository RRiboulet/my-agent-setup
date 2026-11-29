---
status: ready
blocked-by: []
---

# 03: Skills carry Vibe annotations beside the pi notes

**Blocked by:** None (can start immediately) — the `user-invocable` question this ticket originally waited on is settled by direct evidence; no frontmatter or `ALLOWED_KEYS` change is needed.
**Status:** ready

## What to build

The canonical skill set works under Vibe without lying to it: every skill whose prose references pi-specific mechanics gains a Vibe note **alongside** the pi note — invocation syntax (`/name`, not `/skill:name`), harness pointers (`.vibe/` rather than `.pi/` where the statement is harness-specific), and Vibe equivalents where a pi tool has one. `add-model` and `native-web-search` are marked pi-harness-specific rather than rewritten. The scratch plugin's `docs/skill-porting-notes.md` (on this machine at `~/.vibe/plugins/my-agent-vibe/docs/`) holds the per-skill hit list to work from.

## Scope

Prose in `skills/*/SKILL.md` only. No frontmatter changes, no skill deletions, no new files.

## Acceptance criteria

- [ ] Flagged skills carry Vibe notes beside the pi notes; pi-only skills are marked harness-specific
- [ ] `python3 scripts/validate.py` stays green (no new frontmatter keys)
- [ ] No pi behavior regresses: pi-facing text that is correct for pi is untouched

## Validation

`validate.py` plus a grep pass showing the annotations; covers R8 (annotations) and R9 (pi unaffected).
