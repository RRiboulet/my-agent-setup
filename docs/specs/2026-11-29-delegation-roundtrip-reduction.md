# Delegation roundtrip reduction (pi + Vibe parent guardrails)

Prior art: [2026-11-27-pi-orchestration-parity-and-token-efficiency.md](2026-11-27-pi-orchestration-parity-and-token-efficiency.md)
(token-efficiency constraints on injected context) and
[2026-11-29-no-waves-pragmatic-orchestrator-only.md](2026-11-29-no-waves-pragmatic-orchestrator-only.md)
(what stays: `/delegation` + `!direct`, settlement gate, loop breaker, advisor,
locks, event bus on pi; the hook port on Vibe). This spec reworks only the
edges of the Pragmatic Orchestrator delegation workflow, not its core split.

## Objective

In `enforce` mode the parent currently learns to delegate only by being denied:
each rule violation costs a roundtrip, the edit cap is blunt (1 file per turn
regardless of size, so a two-file 10-line fix forces a full `coder` spawn), the
discovery budget is fixed by prompt classification for the whole turn, settlement
burns `settleAttemptCap` attempts while child runs are still live, and a failing
Vibe guardrail hook fails open without anyone noticing. Each of these adds
avoidable latency or subagent spawns. The workflow shipped in v2.2.0 (#248) on
both harnesses sharing one config schema, so this is the moment to align the
edges before the two implementations drift.

## Current behavior

- pi defaults (`.pi/extensions/orchestrator/delegation.ts`, `DEFAULT_DELEGATION_CONFIG`):
  `mode: "enforce"`, `maxEditedFilesPerTurn: 1`, `maxEditLines: 20`,
  `discoveryBudgets` { security: 2, implement: 4, "quick-fix": 4, debug: 5,
  review: 5, qa: 8 } classified once per user prompt, `steerUnlockThreshold: 2`,
  `settleAttemptCap: 2`, `reviewThresholdFiles: 2`, `reviewThresholdLines: 50`.
- Every parent write/edit/budget violation is a hard deny whose reason names the
  role to delegate to (e.g. `Parent cannot invoke \`write\` directly. Delegate …
  subagent({ role: "coder" … })`), so the first offense of every rule in a fresh
  session costs a denied call.
- Parent `bash` is a read-only allowlist; settlement with live runs blocks up to
  `settleAttemptCap` unless `block.waitForSubagents: true` is configured
  (`waitForSubagents` defaults to false without `.pi/orchestrator.json`).
- Vibe parity: `vibe-plugin/ai.mistral.vibe/scripts/lib/config.mjs`
  `DEFAULT_CONFIG` mirrors the same defaults (`maxEditedFilesPerTurn: 1`,
  `maxEditLines: 20`, `steerUnlockThreshold: 2`, mode `enforce`); nine hooks in
  `hooks.toml` are all non-strict, so a hook error fails open silently.

## Required behavior

1. **R1 — soft first offense per turn.** In `enforce`, the first violation of a
   given parent rule (write, edit cap, unread file, discovery budget) in a turn
   is allowed once with a steering warning naming the role; the second violation
   of the same rule in the same turn hard-denies as today. `!direct`, `warn`,
   and `off` modes are unchanged.
2. **R2 — size-aware edit cap.** The per-turn edit cap becomes a combined budget:
   up to `maxEditedFilesPerTurn` files (default raised 1 → 2) **and** up to
   `maxEditLines` total changed lines across those files. A two-file 10-line fix
   stays in the parent; a third file or the line budget overflow delegates to
   `coder`.
3. **R3 — discovery budget refills on task-shape change.** When the turn is
   reclassified (e.g. `implement` → `debug`), the discovery count resets once
   per turn to the new mode's budget instead of burning out mid-task. Exceeding
   the (final) budget still blocks with the `explore` routing message.
4. **R4 — settle parks by default.** With live delegated runs at settle and no
   explicit `block.waitForSubagents`, the default becomes `true`: park without
   spending a `settleAttemptCap` attempt and wake via `orchestrator-resume` when
   the last run settles. Explicit `false` preserves today's blocking behavior.
5. **R5 — fail-open is visible (Vibe).** When a guardrail hook errors and fails
   open, emit one session-level notice that enforcement degraded (best-effort
   once per guardrail per session under normal state operation; it may repeat
   if the state layer itself fails open); the gated action still proceeds
   (fail-open safety is unchanged).

## Non-goals

- No change to role→model routing, the model ladder, thinking levels, or
  `--tools` allowlists per role.
- No change to reserve locks, the loop breaker, the commit/PR gate, the review
  thresholds (2 files / 50 lines), the post-edit tests gate, `CHANGELOG.md`
  union-merge behavior, or the `enforce` default itself.
- Worker children (`PI_ORCHESTRATOR_ROLE=worker`, Vibe subagents) stay ungated;
  no nested orchestration.
- No wave machinery (removed in v2.2.0); nothing here reintroduces it.
- Not implemented by this spec — it is the input to tickets/implementation.

## Constraints

- One schema, two loaders: new keys must exist with identical names and defaults
  in pi's `DelegationConfig` (`.pi/orchestrator.json` "delegation" section, global
  `orchestrator-delegation.json`, env override) and Vibe's
  `.vibe/orchestrator.json` / `~/.vibe/orchestrator.json` — pi is the reference,
  Vibe defaults give pi parity. *(Ticket-09 amendment, 2026-11-30: as shipped
  this holds for the behavior-shared keys only — on pi `block.waitForSubagents`
  lives solely in the top-level `block` of `.pi/orchestrator.json` (gate
  config, project file) after ticket 08/F4 removed the delegation-side mirror,
  so it never reaches `DelegationConfig` or the env layer; on Vibe
  `discoveryReclassifyRefill` and `block.waitForSubagents` are
  accepted-but-inert at `false` where pi defaults both to `true`.)*
- Backward compatibility: configs without the new keys get the new defaults; no
  migration, and `readDelegationConfig` must still return `warnings: []` on a
  default setup (see `docs/harness/pi-local-setup.md`).
- Fail-open remains: a broken hook must never trap the session (R5 adds
  visibility only, never a deny).
- Token cost: injected orchestrator context must not grow materially (the
  2026-11-27 spec's cold-cache bloat finding applies); steering warnings reuse
  the existing denial reason strings.
- All existing suites must keep passing unchanged in behavior except where a
  required behavior explicitly alters it.

## Design decisions

- Enforcement stays at the existing seams — pi `tool_call`/`tool_result` hooks
  in `delegation.ts` / `delegation-runtime.ts`; Vibe `parent-gate.mjs`
  (`pre_tool`) with per-turn state in `$PLUGIN_DATA`. No new hooks; the loop
  breaker, reserve-lock, and commit-gate hooks are untouched.
- New config keys (names finalized at implementation): a soft-first-offense
  toggle (default on), `maxEditedFilesPerTurn` default 2 with total-lines
  semantics, a reclassify-refill toggle (default on), and
  `block.waitForSubagents` default true. All merged through both config loaders
  with the existing layered-merge + warnings machinery.
- Trade-off accepted for R1: deterministic hard-deny becomes warn-once per rule
  per turn, so a parent could legally perform one warned action of each kind per
  turn. Rejected alternative: keep hard deny but shorten denial messages — that
  does not remove the wasted roundtrip, which is the point of R1.
- Trade-off accepted for R2: file count and line budget are both still enforced;
  only their combination relaxes. Rejected alternative: raise `maxEditLines`
  alone — the line budget was not the blunt part.

## Test seams

Extend existing suites; add no new seam unless a behavior has none:

- pi: `orchestrator-delegation.test.ts` (caps, denial reasons, R1/R2),
  `orchestrator-delegation-runtime.test.ts` (turn state, discovery counting, R3),
  `orchestrator-steering.test.ts` (steer-unlock interplay with R1),
  `orchestrator-gate.test.ts` + `orchestrator-park-lifecycle.test.ts` (R4
  park/wake), all under `.pi/extensions/subagent/test/`.
- Vibe: `vibe-plugin/tests/parent-gate.test.mjs` (R1/R2 matrices),
  `config.test.mjs` (defaults + layering + warnings), `orchestrator-context.test.mjs`
  (injected text unchanged or minimally grown), `delegation-settle-verify.test.mjs`
  and `live-smoke.test.mjs` (R4), plus one hook-error case proving the R5 notice
  while the action still proceeds.
- Docs updated in the same change: `docs/harness/extensions.md`,
  `docs/harness/vibe.md`, `docs/harness/subagents.md`.

## Acceptance criteria

- [ ] AC1 (R1): in `enforce`, the first same-rule parent violation in a turn is
      allowed with a steering warning; the second hard-denies with the existing
      role-routing reason; `!direct`/`warn`/`off` behave as before.
- [ ] AC2 (R2): a parent may edit 2 files in one turn when total changed lines
      ≤ `maxEditLines`; a third file, or exceeding the line total, delegates to
      `coder`.
- [ ] AC3 (R3): a turn reclassified mid-session (implement → debug) gets one
      budget refill; after the refill is spent, exceeding blocks and routes to
      `explore`.
- [ ] AC4 (R4): with default config and a live child, settle parks without
      spending an attempt and the parent wakes on the last `run-settled`;
      `waitForSubagents: false` keeps the old blocking behavior.
- [ ] AC5 (R5): a failing guardrail hook in Vibe emits one session-level
      degradation notice per guardrail under normal state operation (best-effort
      once per guardrail per session; it may repeat if the state layer itself
      fails open) and still lets the action proceed.
- [ ] All existing tests pass: `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts`
      and `node --test vibe-plugin/tests/*.test.mjs`.

## Verification

- The two `node --test` commands above, run per `AGENTS.md` Tests.
- Config sanity: `readDelegationConfig` reports `warnings: []`, `mode:
  "enforce"`, and the new defaults (procedure in `docs/harness/pi-local-setup.md`).
- Manual smoke: one `enforce` session attempting the same parent write twice —
  first allowed with warning, second denied; one two-file small edit succeeding
  in the parent; one settle during a live child parking and resuming.

## Open assumptions

- Scope is exactly the five friction items discussed on 2026-11-29 (R1–R5); if
  the owner wants a subset, tickets split accordingly. Risk: low.
- The new defaults (soft first offense, `maxEditedFilesPerTurn: 2`,
  `waitForSubagents: true`) are behavior changes for existing enforce-mode
  users; assumed acceptable for this personal repo where `enforce` is already
  the default. Confirm with the owner before implementing. Risk: medium.
- Vibe's `agents.*` steer-unlock threshold stays 2 and interacts with R1's
  warn-once accounting the same way on both harnesses. Risk: low.
