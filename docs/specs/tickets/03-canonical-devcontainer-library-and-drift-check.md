---
status: ready
blocked-by: []
---

# 03: The kit hosts canonical devcontainer scripts, a guarded volume-prep contract, and a drift checker

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

my-agent-setup gains a canonical library of the devcontainer blocks its consumers currently copy-drift: guarded pi-config volume preparation, zsh/Powerlevel10k seeding, theme merge, trust.json merge, OSC52 clipboard shim, gh section, and model-catalog refresh. The new volume-prep contract is one idempotent step run before any other postCreate write: repair volume ownership first, prune only symlinks that readlink exactly to shared-state paths (never unknown links), then seed atomically (staged temp + rename) with umask 077 / dir 700 / files 600 discipline. Decision (spec A2, taken): the shared `~/.pi/shared-agent-state` bind mount stays and the contract makes it safe. Alongside the library, an offline drift checker hashes each consumer repo's vendored copies against the canonical ones and names the repo on mismatch. Purely additive: no consumer repo changes, checker not yet enforced anywhere. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R3, R4 foundations; D3, D4).

## Scope

New files inside the my-agent-setup repo only: canonical script library, the guarded volume-prep script, its poisoned-volume test (extend the existing shared-pi-state test pattern: a scratch dir with root-owned entries and dangling shared-state symlinks, prep twice, second run byte-identical), and the drift checker with a self-test. Leave consumer adoption, CI enforcement, and devc stamp changes to tickets 04-07.

## Acceptance criteria

- [ ] The poisoned-volume test passes against a scratch dir (root-owned entries + dangling exact-match links) and a second prep run converges without changes.
- [ ] Prep refuses to delete any symlink that does not readlink exactly to a shared-state path (test proves it).
- [ ] The drift checker self-test passes; a report-mode run over the four consumer repos prints their current drift without failing any build.

## Validation

Script-level, no docker needed (scratch-dir simulation). Run the new test suites offline. Covers spec R3 contract and the R4/D4 foundation.
