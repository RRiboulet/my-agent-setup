---
status: ready
blocked-by: []
---

# 02: pupkeep rebuilds green against kit v3.1.0 with the Vibe layer retired

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

`devc rebuild pupkeep` succeeds with the version policy at `latest` (resolving to v3.1.0), and every Mistral Vibe reference is gone from the devcontainer definition: the Dockerfile assertion layer for vibe-plugin, the version-checker's mistral-vibe subject and its wiring assertions, the seed-vibe call and test suites in postCreate, the vibe volume in compose, and the VIBE_HOME / MISTRAL_API_KEY environment in devcontainer.json. Decision (spec A1, taken): retire Vibe; do NOT pin the kit to a v2.x tag. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R1, D1).

## Scope

The pupkeep repo's devcontainer definition only: Dockerfile, postCreate, check-agent-versions.sh (subjects reduced three to two), compose, devcontainer.json, CI workflows that reference vibe. No shared-block consolidation (ticket 07 does that). Historical/uninstall cleanup paths for the old vibe root may remain.

## Acceptance criteria

- [ ] `devc rebuild pupkeep` succeeds with my-agent-setup.version resolving to v3.1.0.
- [ ] A case-insensitive grep for vibe across pupkeep's devcontainer definition returns only historical/uninstall-cleanup paths.
- [ ] The version-checker passes offline with the reduced two-subject set.
- [ ] pupkeep's CI devcontainer job and pin-check job are green.

## Validation

Host-run: `devc rebuild pupkeep` then run the version-checker offline; grep sweep for vibe; push to CI. Covers spec R1.
