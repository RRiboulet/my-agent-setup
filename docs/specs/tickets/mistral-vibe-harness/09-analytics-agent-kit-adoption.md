---
status: done
blocked-by: ["07"]
---

# 09: analytics-agent's devcontainer installs both agents the same way

**Blocked by:** 07 (the kit proven in this repo)
**Status:** done

## What to build

On an `agent-kit-vibe` branch in the analytics-agent repository (checkout on oracle): the same kit adoption as pupkeep — vendored kit, latest-resolution version files for both CLIs, `uv` + Vibe image layers, the private `VIBE_HOME` volume, `MISTRAL_API_KEY` to `containerEnv`, postCreate Vibe seeding — with the project's own specifics intact (the postgres service, its ports, its Python toolchain). A `devc` rebuild plus an in-container smoke for both agents proves it; analytics-agent's own checks stay green.

## Scope

analytics-agent's `.devcontainer` and its tests. Not: this repo, not the postgres data.

## Acceptance criteria

- [x] Rebuild succeeds; both pi and Vibe run inside with their volumes
- [x] Version records match what the container reports for both CLIs
- [x] analytics-agent's existing tests stay green

## Validation

`devc` rebuild, dual in-container smoke, and the repo's checks; covers R3, R4, R5 in analytics-agent.

## Evidence

- Branch rebased onto `dev` before validation.
- Real-volume `devc rebuild analytics-agent` green against my-agent-setup v2.2.2 (release v2.2.2; canonical PRs #250, #252). Rebuild log with the v2.2.2 auto-migration: `/tmp/analytics-agent-vibe-final/rebuild-v2.2.2.log`.
- The pre-existing dangling managed link `/opt/agent-setup-vibe/my-agent-setup` was migrated automatically during postCreate — no `--force` needed (the nested-stale-link migration from #252).
- Container reports pi 1.7.0 and mistral-vibe 3.1.5, matching the latest-resolution records.
- Project's own specifics intact: postgres service, its ports, and the Python toolchain untouched. Real logs from the in-container runs (no live MCP server): `pytest` 530 passed / 1 skipped (`/tmp/analytics-agent-vibe-final/pytest.log`), `ruff check` green (`/tmp/analytics-agent-vibe-final/ruff-check.log`), `ruff format --check` clean (`/tmp/analytics-agent-vibe-final/ruff-format.log`).
- Shared pi state restored and verified: shared auth/models links readable.
- Mechanism difference vs pupkeep (08): pupkeep keeps its shared-pi-state flow in place; analytics-agent restored the shared state after the rebuild.
- PR: #18 (`agent-kit-vibe` -> `dev` in `RRiboulet/analytics-agent`, commit `fac7cab`).
