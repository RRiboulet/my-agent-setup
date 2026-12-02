---
status: done
blocked-by: []
---

# 03: Manifest version parity, deploy pre-flight checklist, and Pi guidance updates

**Blocked by:** None (can start immediately)
**Status:** done

## What to build

Package version metadata stays synchronized with the changelog as a single source of truth, operational deploy skills define a read-only pre-flight readiness check, and Pi instructions retire unenforceable prose permission preambles in favor of clear codemode quoting, edit-retry discipline, and crisp separation between git worktrees and workspace reservations.

## Scope

- Synchronize the package manifest version (`3.1.0`) with the top numbered release heading in the changelog, enforce version parity in the repository validator, and document the requirement in the changelog update skill.
- Add a read-only deploy pre-flight readiness checklist to the idempotent-operations skill covering script executable mode and interpreter checks, required environment variables, outbound proxy and network configuration, and immutable artifact digests versus mutable latest tags.
- Retire the mandatory `> **About to run:**` prose permission note rule from Pi instructions.
- Add concise codemode string and JSON quoting/escaping guidance and read-before-retry-edit guidance to Pi instructions, along with guidance on raising `subagent_wait` `timeoutMs` for long builds and deployments.
- Clarify across orchestration documentation and instructions that git worktrees own intra-session parallel worker isolation while `orchestrator_workspace` and `orchestrator_reserve` are scoped strictly to cross-session peers sharing a worktree.

## Acceptance criteria

- [x] The package manifest version matches the top numbered release in the changelog, and the repository validator fails if they diverge.
- [x] The changelog update skill documents keeping the package manifest version synchronized with the release heading.
- [x] The idempotent-operations skill defines the read-only deploy pre-flight check (executable mode and interpreter, required environment variables, proxy/network config, and immutable digest vs mutable latest tag).
- [x] Mandatory `> **About to run:**` prose rules are removed from Pi instructions, and concise codemode escaping, read-before-retry-edit, and long-wait `timeoutMs` guidance are present.
- [x] Orchestration docs and instructions cleanly distinguish intra-session git worktrees from cross-session workspace reservations.

## Validation

Covers spec R8 docs, R10 docs, R11 docs, and R12 (AC8 prose retirement, AC10 skill checklist, AC11 quoting and edit guidance, AC12). Proven by the repository validator, package manifest, changelog structure, and coding-skills test suites.
