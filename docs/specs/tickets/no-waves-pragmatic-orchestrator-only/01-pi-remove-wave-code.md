---
status: done
blocked-by: []
---

# 01: pi — remove the wave engine, keep the Pragmatic Orchestrator green

**Blocked by:** None (can start immediately)
**Status:** done

## What to build

The pi orchestrator extension no longer contains or registers any ticket-wave machinery:
no `/orchestrate` command, no `orchestrator_wave` tool, no wave state, no `block.wave`
gate condition, no wave-aware commit blocking. The generic Pragmatic Orchestrator
(`/delegation`, `!direct`, settlement gate `/gate`, loop breaker, advisor, workspace /
reserve locks, typed event bus, role routing, parent guardrails) is untouched and its
test suites stay green.

## Scope

- Delete `.pi/extensions/orchestrator/wave.ts`, `wave-runtime.ts`, `wave-tickets.mjs`,
  `wave-ladder.mjs`, `wave-ladder.json` and the four `orchestrator-wave*.test.ts`
  suites under `.pi/extensions/subagent/test/`.
- Rewire `.pi/extensions/orchestrator/index.ts`: remove wave registration, wave state
  reconstruction, and wave event handling; keep every other registration intact.
- Remove the `"wave"` condition kind and `block.wave` default from `gate.ts`, and the
  wave-aware commit blocking / `ready_to_commit` satisfaction in the delegation
  completion gate, so commits are governed only by the generic post-edit
  test/review gates.
- Keep `package.json`'s `pi.extensions` entry pointing at the same `index.ts` (the
  package-manifest test must stay green).
- Do NOT touch docs, AGENTS.md, README, skills prose, CHANGELOG, or `vibe-plugin/` —
  other tickets own those. Do NOT touch `docs/specs/2026-11-24*` (ticket 02 removes it).

## Acceptance criteria

- [ ] `grep -rn "orchestrator_wave\|WAVE_TOOL\|WAVE_COMMAND\|waveState\|block\.wave\|\"wave\"" .pi/extensions/` returns nothing
- [ ] Deleted files are gone from the working tree; no dangling imports of them remain
- [ ] `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts` passes (run `bash .pi/extensions/subagent/test/setup-deps.sh` first if the suites can't load pi's packages)
- [ ] `node --test .pi/extensions/subagent/test/package-manifest.test.ts` and `orchestrator-delegation.test.ts` pass unchanged

## Validation

The subagent test glob above, plus `node tools/branch-base.mjs`. Covers spec R1 (code half).

## Rules for this work

Work on branch `remove-waves-pragmatic-orchestrator-only` (already checked out). Do NOT
commit, push, or open a PR — leave changes in the working tree and report. Keep LF line
endings. Report: files deleted/changed, test output summary, anything you could not
remove cleanly.
