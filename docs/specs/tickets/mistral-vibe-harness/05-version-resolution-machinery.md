---
status: ready
blocked-by: ["01"]
---

# 05: Version resolution machinery resolves and records both CLIs

**Blocked by:** 01 (registry query methods)
**Status:** ready

## What to build

The canonical kit core: version files that say `latest`, and a resolution step that resolves and **records** — the pi CLI from its npm registry, `mistral-vibe` from PyPI, and the my-agent-setup release from git tags (the existing `resolve-pi-agent-setup` pattern, extended). Records are written where a Dockerfile copy can consume them, exact-tag fallback stays offline and deterministic, and sh tests cover both paths in the existing `resolve-pi-agent-setup.test.sh` style.

## Scope

The kit scripts and their tests in this repo. Not: Dockerfiles, containers, the app repos.

## Acceptance criteria

- [ ] Resolution records all three releases; re-running is idempotent
- [ ] Exact pins resolve offline; `latest` hits the registries
- [ ] sh tests pass

## Validation

The sh test suite; covers R3 (machinery half) and R4 (canonical kit core).
