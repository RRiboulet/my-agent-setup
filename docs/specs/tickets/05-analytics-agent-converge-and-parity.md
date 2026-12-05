---
status: ready
blocked-by: ["03"]
---

# 05: analytics-agent builds on the canonical model and can push after a rebuild

**Blocked by:** 03 (canonical library and drift checker)
**Status:** ready

## What to build

The analytics-agent devcontainer consumes the canonical kit library: shared blocks replaced (including the gh section, which registers the system-wide git credential helper the other three images already carry), guarded volume-prep adopted while keeping its existing exact-match dangling-symlink guard (now canonical), and hardcoded Dockerfile version ARGs replaced by the policy/record model with a resolver and gates. The `ln -sfn` versioned-clone shape converges on the stable-real-path model the standard checker enforces. The github-cli feature is pinned and the devcontainer feature lock refreshed to match sibling pins. Net effect: `git push` over https works from inside a freshly rebuilt container. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R3, R4, R5; D2, D5).

## Scope

The analytics-agent repo only: Dockerfile, postCreate, resolver wiring, devcontainer.json feature pins, devcontainer-lock refresh, CI. No change to its Postgres service or project build steps.

## Acceptance criteria

- [ ] From inside the rebuilt container, `git push` over https succeeds (credential helper registered system-wide, matching the other three repos).
- [ ] A poisoned-volume rebuild (root-owned + dangling links) completes postCreate.
- [ ] Version pins come from policy/record files; the offline checker and drift checker pass and are wired into CI.
- [ ] The feature lock matches sibling pins (common-utils and github-cli consistent across repos).

## Validation

Host-run: poisoned rebuild, push test inside the container (trivial commit), offline checkers, lock diff review, CI. Covers spec R3, R4, R5.
