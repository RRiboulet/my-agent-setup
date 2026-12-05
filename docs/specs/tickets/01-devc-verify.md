---
status: ready
blocked-by: []
---

# 01: A rebuild can be verified end-to-end with `devc verify`

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

A new `devc verify <name|path>` subcommand that proves a devcontainer rebuild is healthy: it re-runs the repo's version assertion gates, prints the installed my-agent-setup tag and pi CLI version, surfaces warn-only postCreate concerns as warnings, and exits non-zero with a message naming the fix when anything drifts. When the container is not running, the host-side gates still run and the version report degrades to a warning. Read-only: takes no lock, writes no config stamp. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (R6, D6).

## Scope

The devc CLI in the my-agent-setup repo only. No consumer-repo changes, no CI wiring (per-repo tickets do that). Today's divergent per-repo gates must all be invocable; normalize how devc finds and runs them.

## Acceptance criteria

- [ ] `devc verify <repo>` on a healthy repo exits 0 and prints the installed kit tag and pi version.
- [ ] Against a repo with a deliberately wrong pin (pupkeep's current dead vibe pin is a real instance), it exits non-zero and the message names the fix.
- [ ] With no container running, host-side gates still execute; the missing container is a warning, not a failure.
- [ ] No config stamp is written and no lock is taken.

## Validation

Host-run with docker available: `devc rebuild pupkeep || true` then `devc verify pupkeep` (expect non-zero naming the vibe drift today); `devc verify` on a healthy repo. Covers spec R6.
