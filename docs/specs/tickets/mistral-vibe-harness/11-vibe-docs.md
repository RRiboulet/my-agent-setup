---
status: ready
blocked-by: ["02", "03", "04", "07"]
---

# 11: The harness docs describe the Vibe path completely

**Blocked by:** 02, 03, 04, 07 — docs follow implemented reality, not the plan
**Status:** ready

## What to build

`docs/harness/vibe.md` (installation, usage, the model ladder, the gates and wave state, the `vibe mcp add` commands, the ssh+tmux note), the Vibe section of `docs/harnesses.md`, the devcontainer recipe for adopting the kit in another project (lol-dataset named as the next candidate), and any README/generated-index updates the repo's checkers require.

## Scope

Docs and generated index sections only. Not: new behavior.

## Acceptance criteria

- [ ] A new machine's Vibe setup is followable from the docs alone
- [ ] Repo checks green (`scripts/validate.py`, the tools checkers)

## Validation

The repo's check commands plus a doc read-through; covers R8.
