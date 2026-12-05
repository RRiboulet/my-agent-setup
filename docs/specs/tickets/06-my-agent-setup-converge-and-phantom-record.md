---
status: ready
blocked-by: ["03"]
---

# 06: my-agent-setup's own container runs on its canonical scripts with no phantom record

**Blocked by:** 03 (canonical library and drift checker)
**Status:** ready

## What to build

The kit's own devcontainer consumes the canonical library it now hosts: its postCreate shared blocks match canonical, the guarded volume-prep is adopted, and the requirement for a `my-agent-setup.resolved` record is removed — nothing consumes it (the checkout is the package), so a fresh clone comes up cleanly. Because the canonical library lives outside `.devcontainer/`, extend the devc config-stamp hash inputs to cover the library path so kit rebuilds trigger on library edits. The drift checker is enforced in the kit's CI. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R7, R3, R4; D4 stamp constraint).

## Scope

The my-agent-setup repo only: its own postCreate/assertion scripts, devc stamp inputs, CI. Extending the stamp hash invalidates existing stamps once (forcing a rebuild) — expected and acceptable.

## Acceptance criteria

- [ ] A fresh clone of my-agent-setup comes up via `devc up` with no missing-record failure.
- [ ] The kit's postCreate shared blocks are byte-identical to canonical; drift checker enforced in CI.
- [ ] Editing a canonical library file makes `devc doctor` report a stale config for the kit's own container (stamp-hash extension bites).
- [ ] A poisoned-volume rebuild completes postCreate.

## Validation

Host-run: fresh-clone `devc up`, poisoned rebuild, doctor staleness after a deliberate canonical edit (then revert), offline checkers, CI. Covers spec R7, R3, R4 for the kit repo.
