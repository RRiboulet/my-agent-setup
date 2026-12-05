---
status: ready
blocked-by: ["03"]
---

# 04: lol-dataset builds reproducibly on the canonical model

**Blocked by:** 03 (canonical library and drift checker)
**Status:** ready

## What to build

The lol-dataset devcontainer consumes the canonical kit library: its postCreate's shared blocks are replaced with the canonical copies (guarded volume-prep first), and the pi CLI moves from `@latest` with no record to the policy/record model — a `.version` file, an initializeCommand resolver writing `.resolved`, and build/postCreate/CI assertion gates. The inline Dockerfile ls-remote fallback resolution path is deleted; exactly one path remains. Two consecutive rebuilds ship the identical pi CLI. The drift checker is enforced in this repo's CI. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R2, R3, R4; D2).

## Scope

The lol-dataset repo only: Dockerfile, postCreate, resolver wiring, version-record files, CI. Direct `docker build` without initializeCommand stays fail-fast by design (spec A3) — the message must name the resolver fix.

## Acceptance criteria

- [ ] Two consecutive `devc rebuild lol-dataset` runs report the same `pi --version`, backed by a committed-or-recorded policy/record pair.
- [ ] A rebuild against a poisoned pi-config volume (root-owned dirs, dangling shared-state symlinks) completes postCreate; a second run converges.
- [ ] The offline version-checker and drift checker pass and are wired into CI.
- [ ] A direct `docker build` without records fails with a message naming the resolver fix.

## Validation

Host-run: two rebuilds with a `pi --version` diff, one poisoned-volume rebuild, offline checkers, CI. Covers spec R2, R3, R4 for this repo.
