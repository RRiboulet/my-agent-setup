---
status: ready
blocked-by: []
---

# 02: Plugin lives in the repo with green test suites

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

The Vibe plugin ships inside this repository and its components pass the repo's checks. The tested scratch prototype (installed at `~/.vibe/plugins/my-agent-vibe` on this machine, with its README and porting-notes doc) is the source: the Agent Plugins 1.0 manifest with the `ai.mistral.vibe` extension, the `orchestrate` wave skill with its frontier script, the `coder`/`reviewer`/`security-reviewer`/`explore` subagent profiles, the commit and verification gates, the example tickets, and the porting notes.

Repo-version changes against the prototype:

- The role profiles pin their models per the spec's ladder: `reviewer` and `security-reviewer` = `zai-glm-5-3`; `explore` = `deepseek-v4-1-flash-1017`; `coder` = `zai-glm-5-3-flash`.
- `node --test` suites cover the frontier calculator (frontier, cycle, dangling blocker, done-releases-dependent) and both gates (park / deny / allow / fail-open), in the repo's existing test style.
- The repo's existing checks stay green (`scripts/validate.py`, `scripts/test.sh`, the tools checkers), adjusting validator scope if the new directory trips anything.

## Scope

The plugin directory, its tests, and any validator/test-harness adjustment it needs. Not: the installer (04), skills annotations (03), devcontainers (07+).

## Acceptance criteria

- [ ] Plugin tree complete in the repo (manifest, skill, profiles, gates, examples, porting notes)
- [ ] `node --test` suites pass for the frontier script and both gates
- [ ] `python3 scripts/validate.py` and `bash scripts/test.sh` stay green

## Validation

The repo's check commands, run in the worktree; covers R2.
