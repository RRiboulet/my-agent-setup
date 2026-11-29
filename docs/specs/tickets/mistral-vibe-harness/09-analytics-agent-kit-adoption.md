---
status: ready
blocked-by: ["07"]
---

# 09: analytics-agent's devcontainer installs both agents the same way

**Blocked by:** 07 (the kit proven in this repo)
**Status:** ready

## What to build

On an `agent-kit-vibe` branch in the analytics-agent repository (checkout on oracle): the same kit adoption as pupkeep — vendored kit, latest-resolution version files for both CLIs, `uv` + Vibe image layers, the private `VIBE_HOME` volume, `MISTRAL_API_KEY` to `containerEnv`, postCreate Vibe seeding — with the project's own specifics intact (the postgres service, its ports, its Python toolchain). A `devc` rebuild plus an in-container smoke for both agents proves it; analytics-agent's own checks stay green.

## Scope

analytics-agent's `.devcontainer` and its tests. Not: this repo, not the postgres data.

## Acceptance criteria

- [ ] Rebuild succeeds; both pi and Vibe run inside with their volumes
- [ ] Version records match what the container reports for both CLIs
- [ ] analytics-agent's existing tests stay green

## Validation

`devc` rebuild, dual in-container smoke, and the repo's checks; covers R3, R4, R5 in analytics-agent.
