---
status: ready
blocked-by: ["01", "04", "05", "06", "07"]
---

# 08: All four devcontainers prove green end-to-end

**Blocked by:** 01 (devc verify), 04, 05, 06, 07 (per-repo convergence)
**Status:** ready

## What to build

No new functionality: prove the whole system. Every one of the four repos (pupkeep, analytics-agent, lol-dataset, my-agent-setup) passes a poisoned-volume rebuild followed by `devc verify`, the drift check bites when deliberately broken, the reproducibility diff passes on lol-dataset, and the acceptance sweep of the spec passes. This is the only ticket that promises the whole system green. Spec reference: docs/specs/2026-12-05-devcontainer-rebuild-hardening.md (all acceptance criteria; §Verification).

## Scope

Verification runs and any minimal fixes their failures expose in the converged repos. No design changes: a failure here reopens the responsible ticket, not this one.

## Acceptance criteria

- [ ] For each of the four repos: poisoned-volume `devc rebuild` then `devc verify` exits 0 and prints the kit tag and pi version.
- [ ] Deliberately editing one repo's shared block makes the drift check fail naming that repo; reverting restores green.
- [ ] Two consecutive lol-dataset rebuilds report identical `pi --version` and records.
- [ ] The push-over-https test succeeds from inside the rebuilt analytics container.
- [ ] A fresh clone of my-agent-setup comes up clean; a direct build without records fails naming the resolver fix.

## Validation

The spec's §Verification command list, host-run, in order. Covers every spec acceptance criterion end-to-end.
