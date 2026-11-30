---
status: done
blocked-by: ["07"]
---

# 08: pupkeep's devcontainer installs both agents the same way

**Blocked by:** 07 (the kit proven in this repo)
**Status:** done

## What to build

On an `agent-kit-vibe` branch in the pupkeep repository (checkout on oracle): vendor the kit, switch the pi and `mistral-vibe` version files to latest-resolution, add the `uv` + Vibe image layers, the private `VIBE_HOME` volume, `MISTRAL_API_KEY` to `containerEnv`, and postCreate Vibe seeding. The existing shared-agent-state flow keeps serving pi untouched. A `devc` rebuild plus an in-container smoke for both agents proves it; pupkeep's own checks stay green.

## Scope

pupkeep's `.devcontainer` and its tests. Not: this repo, not the production containers.

## Acceptance criteria

- [x] Rebuild succeeds; both pi and Vibe run inside with their volumes
- [x] Version records match what the container reports for both CLIs
- [x] pupkeep's existing tests stay green

## Validation

`devc` rebuild, dual in-container smoke, and the repo's checks; covers R3, R4, R5 in pupkeep.

## Evidence

- Real-volume `devc rebuild pupkeep` green against my-agent-setup v2.2.1, then again green against v2.2.2 (canonical PRs #250, #252; releases v2.2.1/v2.2.2). Rebuild logs: `/tmp/pupkeep-vibe-final/rebuild.log` (v2.2.1) and `/tmp/pupkeep-vibe-final/rebuild-v2.2.2.log` (v2.2.2, verified green against both releases).
- Container reports pi 1.7.0 and mistral-vibe 3.1.5, matching `.devcontainer/pi-cli.resolved` and `.devcontainer/mistral-vibe.resolved` (latest-resolution records).
- Plugin, skills, and postCreate Vibe seeding verified inside the container; the shared-agent-state flow keeps serving pi untouched.
- pupkeep's checks green in-container: `npm test` at head `9752a85` against my-agent-setup v2.2.2 (Chromium installed in-container) = 1005 tests, 1005 passed, 0 skipped, 0 failed. An earlier host-side run without Chromium = 1004 tests, 996 passed, 8 skipped, 0 failed. Log: `/tmp/pupkeep-vibe-final/npm-test-v2.2.2.log`.
- Upgrade path proven by `.devcontainer/test-vibe-upgrade.sh`. In-container upgrade log: `/tmp/pupkeep-vibe-final/test-vibe-upgrade-v2.2.2.log`.
- PR: #100 (`agent-kit-vibe` -> `main` in `RRiboulet/pupkeep`, commit `0b25b61`).
- Mechanism note: pupkeep keeps the shared-pi-state flow as-is — no restore step was needed.
