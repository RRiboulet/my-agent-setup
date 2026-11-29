---
status: ready
blocked-by: ["04", "05", "06"]
---

# 07: The repo's own devcontainer runs Vibe beside pi

**Blocked by:** 04 (installer), 05 (resolution), 06 (the pi side settles first — same files)
**Status:** ready

## What to build

The my-agent-setup devcontainer grows the Vibe side, mirroring the pi pattern: `uv` + `mistral-vibe` image layers consuming the recorded resolution, a private `VIBE_HOME` volume in compose, `containerEnv` gaining `VIBE_HOME` and `MISTRAL_API_KEY` (from the devc env file) alongside the PI variables, and postCreate seeding the volume — `config.toml` with the model ladder, trust for `/workspace`, and the plugin installed from the workspace checkout through `install.sh --vibe`. Kit sh tests cover the seeding, and a `devc` rebuild on oracle plus an in-container smoke (`vibe --version`, the frontier script on the example tickets) proves it.

## Scope

This repo's `.devcontainer` only. Not: pupkeep/analytics-agent (08/09), the host (10).

## Acceptance criteria

- [ ] Rebuild via `devc` succeeds; `uv` and `vibe` present, versions match the records
- [ ] Vibe runs inside the container with the skill set and plugin from the installer
- [ ] pi still works in the same container

## Validation

`devc` rebuild plus in-container smoke plus the kit sh tests; covers R3, R4, R5, and R7 (container half).
