---
status: ready
blocked-by: ["01", "02"]
---

# 04: install.sh --vibe installs the whole setup, and this machine migrates

**Blocked by:** 01 (junction verdict), 02 (the plugin to install)
**Status:** ready

## What to build

One command installs the harness: `scripts/install.sh --vibe` checks for the CLI and installs it when missing (`uv`, then `uv tool install --python 3.14 mistral-vibe`; on Windows, install or instruct per the platform's file-locking rules), links the skills into `~/.agents/skills` (the existing `--user` destination), writes or refreshes the routing snippet in `~/.vibe/AGENTS.md` (the `--instructions` mechanism), links the plugin into `~/.vibe/plugins/my-agent-vibe` (junction on Windows, symlink elsewhere, `--copy` fallback), and `--uninstall` removes exactly what `--vibe` installed. `scripts/test.sh` gains install/uninstall roundtrip cases.

This dev machine then migrates: the scratch plugin at `~/.vibe/plugins/my-agent-vibe` is removed and replaced by the repo plugin through the new installer, and a fresh session confirms the plugin and `/orchestrate` resolve.

## Scope

`scripts/install.sh`, `scripts/test.sh`, and the migration of this machine. Not: containers, the VPS, docs.

## Acceptance criteria

- [ ] `--vibe` then `--uninstall` roundtrips clean (POSIX paths and Windows Git Bash)
- [ ] `scripts/test.sh` cases pass
- [ ] Scratch plugin gone; a fresh session lists the repo plugin and `/orchestrate` resolves

## Validation

`scripts/test.sh` plus the fresh-session smoke; covers R1 and R10.
