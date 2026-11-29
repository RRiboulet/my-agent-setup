---
status: ready
blocked-by: ["05"]
---

# 06: Latest-pi flows through the btw mirror without breaking the drift gate

**Blocked by:** 05
**Status:** ready

## What to build

This repo's own container and CI consume the recorded latest pi resolution instead of the hardcoded 1.6.1: the `btw` mirror is refreshed in the same change whenever the resolution moves, CI installs the same recorded release the container does, and the drift gate stays green and meaningful — it goes red only when the mirror genuinely drifted from the resolved release.

## Scope

The devcontainer's pi install layer, the `btw` mirror, its tests, and the CI workflow's install command. Not: Vibe wiring (07).

## Acceptance criteria

- [ ] A rebuild installs the recorded latest pi; `pi --version` matches the record
- [ ] The `btw` mirror matches the resolved release and its tests pass
- [ ] CI installs the same recorded release

## Validation

The extension test suite plus a `--no-cache` rebuild (or a CI run); covers R3 for pi in this repo, and R9.
