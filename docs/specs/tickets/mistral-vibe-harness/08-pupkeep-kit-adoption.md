---
status: ready
blocked-by: ["07"]
---

# 08: pupkeep's devcontainer installs both agents the same way

**Blocked by:** 07 (the kit proven in this repo)
**Status:** ready

## What to build

On an `agent-kit-vibe` branch in the pupkeep repository (checkout on oracle): vendor the kit, switch the pi and `mistral-vibe` version files to latest-resolution, add the `uv` + Vibe image layers, the private `VIBE_HOME` volume, `MISTRAL_API_KEY` to `containerEnv`, and postCreate Vibe seeding. The existing shared-agent-state flow keeps serving pi untouched. A `devc` rebuild plus an in-container smoke for both agents proves it; pupkeep's own checks stay green.

## Scope

pupkeep's `.devcontainer` and its tests. Not: this repo, not the production containers.

## Acceptance criteria

- [ ] Rebuild succeeds; both pi and Vibe run inside with their volumes
- [ ] Version records match what the container reports for both CLIs
- [ ] pupkeep's existing tests stay green

## Validation

`devc` rebuild, dual in-container smoke, and the repo's checks; covers R3, R4, R5 in pupkeep.
