---
status: ready
blocked-by: []
---

# 01: Kickoff probes recorded in the spec

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

The spec's remaining open facts are settled and recorded in its Open assumptions section:

- The query method and current latest version for `mistral-vibe` on PyPI.
- The query method and current latest version for the pi CLI on npm.
- Whether a Windows junction reliably serves a plugin link under `~/.vibe/plugins` (test `mklink /J` in a scratch location) or whether `--copy` is the fallback.
- The Mistral-hosted model aliases on this account (`zai-glm-5-3`, `zai-glm-5-3-flash`, `deepseek-v4-1-flash-1017`): record the evidence in hand; final confirmation rides with the first seeded container (07).

The `user-invocable` question is already settled by direct evidence (see the spec): `/name` resolves without the flag, so no `ALLOWED_KEYS` or frontmatter change is needed.

## Scope

The spec file only. No installer, no plugin, no skills.

## Acceptance criteria

- [ ] Open assumptions records each probe's method and result (or its recorded evidence)
- [ ] PyPI and npm queries both return a version
- [ ] Junction verdict recorded (junction works, or `--copy` fallback required)

## Validation

The queries' outputs, quoted in the spec. Covers the spec's Open assumptions.
