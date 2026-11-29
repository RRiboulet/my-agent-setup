---
status: ready
blocked-by: ["04"]
---

# 10: The oracle host runs Vibe in tmux like pi today

**Blocked by:** 04 (installer)
**Status:** ready

## What to build

Host-side on oracle: `uv` and `mistral-vibe` installed, `~/my-agent-setup` on the `vibe` branch, the setup installed through `install.sh --vibe` (skills, plugin, `~/.vibe/AGENTS.md`), the `~/.vibe` config carrying the model ladder, and a tmux smoke proving a session runs with the skills listed and the frontier script executing on the example tickets. pi's host flows are untouched.

## Scope

The oracle host only (no containers). The host's `MISTRAL_API_KEY` for `~/.vibe/.env` stays the owner's manual step — never write keys yourself.

## Acceptance criteria

- [ ] `vibe` runs host-side in tmux with the full skill set and plugin
- [ ] The frontier script runs on the example tickets from the host
- [ ] pi host flows untouched

## Validation

tmux session transcript plus frontier output; covers R6 and R7 (host half).
