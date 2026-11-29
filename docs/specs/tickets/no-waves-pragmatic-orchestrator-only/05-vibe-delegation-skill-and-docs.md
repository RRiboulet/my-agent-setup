---
status: done
blocked-by: ["04"]
---

# 05: vibe — /delegation skill + Vibe docs

**Blocked by:** 04
**Status:** ready

## What to build

The Vibe plugin exposes a user-invoked `/delegation` skill with pi's UX
(`enforce|warn|off|status`) operating on the user and project config files, and the
Vibe documentation describes delegation enforcement, not waves.

## Scope

- New `vibe-plugin/skills/delegation/SKILL.md` (`user-invocable: true`): `/delegation`
  with no args or `status` prints effective mode (user + project layers, project wins),
  active reservations, loop-breaker settings; `/delegation enforce|warn|off` writes the
  project `.vibe/orchestrator.json` delegation mode (creating the file if needed),
  preserving other keys. Prose explains `!direct` and that hooks enforce the mode.
- Rewrite `vibe-plugin/README.md`: layout tree, config schema (shared with pi's
  `.pi/orchestrator.json`), hook table, role model ladder, usage — no waves.
- Rewrite `docs/harness/vibe.md`: install, `/delegation`, hooks/config, model ladder,
  ssh+tmux, devcontainer — remove the wave sections.
- Update the `docs/harnesses.md` matrix row for the plugin.

## Acceptance criteria

- [ ] `/delegation` skill present with `user-invocable: true`; `python3 scripts/validate.py` and `node tools/skills-index.mjs --check` pass
- [ ] `grep -ri "wave" vibe-plugin/README.md docs/harness/vibe.md docs/harnesses.md` shows no live wave behavior
- [ ] README documents the `.vibe/orchestrator.json` schema and each hook

## Validation

`python3 scripts/validate.py`, `node tools/skills-index.mjs --check`,
`node --test vibe-plugin/tests/*.test.mjs`. Covers spec R11, R14 (vibe part).

## Rules for this work

Branch `remove-waves-pragmatic-orchestrator-only`. Do NOT commit/push. LF endings.
Report files changed and check output.
