---
status: ready
blocked-by: ["02", "03"]
---

# 07: pupkeep runs on the canonical scripts, post-Vibe

**Blocked by:** 02 (Vibe retirement — same files), 03 (canonical library and drift checker)
**Status:** ready

## What to build

On top of the Vibe-free tree from ticket 02, pupkeep's postCreate shared blocks are replaced with the canonical copies: guarded volume-prep first (ownership repair before any write), then the standard seeding blocks. The version-checker subjects remain the reduced two-subject set from ticket 02, now sourced canonically. The drift checker is enforced in pupkeep's CI. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R3, R4 for pupkeep).

## Scope

The pupkeep repo only: postCreate and shared-block scripts, checker wiring, CI. No Vibe work (ticket 02 did it) and no new version-policy subjects.

## Acceptance criteria

- [ ] A poisoned-volume `devc rebuild pupkeep` (root-owned dirs, dangling shared-state symlinks) completes postCreate; a second run converges.
- [ ] pupkeep's postCreate shared blocks are byte-identical to canonical; drift checker enforced in CI.
- [ ] The offline version-checker passes with the two-subject set.

## Validation

Host-run: poisoned rebuild, offline checkers, drift check, CI. Covers spec R3, R4 for pupkeep.
