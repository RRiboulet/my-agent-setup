# No waves: Pragmatic Orchestrator only, on pi and Vibe

## Objective

Sessions are run by the frontier model (Mistral Large 4 on pi; on Vibe the parent and
reviewer models follow the Mistral harness spec, see the R3 scope note), which plans,
converses, makes
tiny surgical edits, and runs read-only checks itself, while delegating broad search,
heavy edits/tests, and reviews to `explore` / `coder` / `reviewer` / `security-reviewer`
subagents — enforced deterministically, with the user keeping in-session control. The
ticket-wave machinery (`/orchestrate`, `orchestrator_wave`, `.vibe/wave.json`, wave
gates) spins up a whole feature workload and removes that control; the owner never uses
it and wants it gone from **both** harnesses. What stays is the Pragmatic Orchestrator:
`/delegation` + `!direct`, the settlement gate (`/gate`), loop breaker, advisor,
`orchestrator_workspace` / `orchestrator_reserve` locks, and the typed event bus on pi —
plus a hook-based port of the deterministic core on Vibe.

## Current behavior

- pi: `.pi/extensions/orchestrator/` mixes generic orchestration with wave-specific
  files — `wave.ts` (~2100 lines), `wave-runtime.ts` (registers the `/orchestrate`
  command and the `orchestrator_wave` tool), `wave-tickets.mjs`, `wave-ladder.mjs` +
  `wave-ladder.json`; the settlement gate has a wave condition (`block.wave`, default
  true) and wave-aware commit blocking; four `orchestrator-wave*.test.ts` suites exist;
  `docs/specs/2026-11-24-orchestrate-tiered-subagent-dispatch.md` (+ tickets) specs the
  wave; `skills/implement/SKILL.md` and `skills/to-tickets/SKILL.md` point at
  `/orchestrate`; `docs/harness/*.md`, `docs/harnesses.md`, `AGENTS.md`, `README.md`,
  `CHANGELOG.md` document it.
- Vibe: `vibe-plugin/` (installed by `scripts/install.sh --vibe` as
  `~/.vibe/plugins/my-agent-vibe`, asserted by `scripts/test.sh`, CI
  `.github/workflows/checks.yml`) ships the `/orchestrate` wave skill +
  `frontier.mjs`, four wave-keyed hooks reading `.vibe/wave.json` (`wave-commit-gate`,
  `wave-parent-gate`, `wave-orchestrator-context`, `wave-verify-gate`), four role
  agent profiles, `examples/tickets/`, and per-gate test suites. Last session's
  uncommitted work added `parent-gate.mjs` / `orchestrator-context.mjs` (still
  wave-keyed); its shell allowlist and child-exemption logic passed 47/47 plugin tests
  plus a live stdin-payload smoke test.
- Vibe platform surface (from the installed Vibe docs): plugin hooks are shell scripts
  that can deny/rewrite at `pre_tool`, inject context at `pre_agent`, and deny at
  `post_agent` (shared retry budget of 3 per turn); they **cannot** remove a tool from
  the model mid-session, and Vibe has no native delegation mode, workspace locks, or
  event bus. Subagents are spawned by the model via `agents.spawn` with
  `config_name = "<plugin>:<role>"`. Plugin hooks run with `PLUGIN_ROOT` /
  `PLUGIN_DATA` set. Hooks receive the full event payload (incl. `session_id`,
  `turn_id`, `parent_session_id`, `tool_name`, `tool_input`) as JSON on stdin and
  answer with `{"decision":"deny","reason":…}` on stdout; failures fail open unless
  `strict`.

## Required behavior

- **R1 — pi wave removal.** Delete the wave-specific extension files
  (`wave.ts`, `wave-runtime.ts`, `wave-tickets.mjs`, `wave-ladder.mjs`,
  `wave-ladder.json`), the `/orchestrate` command, the `orchestrator_wave` tool, the
  `block.wave` gate condition and wave-aware commit blocking, the four
  `orchestrator-wave*.test.ts` suites, the wave spec + its tickets, and every wave
  section in `docs/harness/extensions.md`, `docs/harness/workflow-schema.md`,
  `docs/harnesses.md`, `docs/harness/reviews.md`, `AGENTS.md`, `README.md`, and the
  `/orchestrate` pointers in `skills/implement/SKILL.md` and `skills/to-tickets/SKILL.md`
  (rewritten to point at `/delegation`). The generic orchestrator — `delegation.ts` /
  `delegation-runtime.ts` (`/delegation`, `!direct`, discovery budgets, parent caps,
  read-only shell, role→model routing, post-edit gates), `gate.ts` (`/gate`,
  `orchestrator_override`), `loop.ts`, `advisor.ts`, `events.ts`, `workspace*.ts`
  (`orchestrator_workspace` / `orchestrator_reserve`), `role.ts` — is **unchanged**.
  CHANGELOG history entries stay (they are a record); the `## Unreleased` section is
  rewritten to describe the removal.
- **R2 — repo pi gate stays report-only.** This repo continues to commit no
  `.pi/orchestrator.json`; the settlement gate remains advisory here.
- **R3 — Vibe plugin restructure.** Remove `skills/orchestrate/` (+ `frontier.mjs`),
  all four wave hooks and their scripts/tests, and `examples/tickets/`. Keep the plugin
  named `my-agent-vibe` (namespace `mav`), bump `0.2.0 → 0.3.0`, strip wave wording from
  `plugin.json`. Keep the four agent profiles with their pins — `explore` =
  `deepseek-v4-1-flash-1017` (read-only), `coder` = `mistral-medium-latest` (full
  toolset), `reviewer` / `security-reviewer` = `mistral-large-latest` (read-only) — with
  wave references removed from their instructions. Parent/session model stays Mistral
  Large 4 (`mistral-large-latest`, already seeded by `.devcontainer/seed-vibe.sh` and
  the user's `config.toml`).
  Scope note (owner decision): these are the historical Vibe model pins, recorded as
  they stood before the Mistral harness work; pi routing is unchanged by this note. For
  Vibe, R7 of `docs/specs/2026-11-29-mistral-vibe-harness.md` supersedes the pins above
  — `zai-glm-5-3` for parent, `reviewer`, and `security-reviewer`.
- **R4 — Shared config schema, two paths.** pi reads `.pi/orchestrator.json`, Vibe reads
  `.vibe/orchestrator.json` (project) over `~/.vibe/orchestrator.json` (user; project
  wins). Both use the same keys: `delegation.mode` (`"enforce"` **default when
  unconfigured**, plus `warn` / `off`), `delegation.directPrefix` (`"!direct"`),
  `delegation.maxEditedFilesPerTurn` (1), `delegation.maxEditLines` (20),
  `delegation.steerUnlockThreshold` (2), `verification.command`, `workspace.lockScope`;
  Vibe-only additions: `reservations` and `loopBreaker` blocks. Documented once.
- **R5 — Vibe parent guardrails (`pre_tool` hook).** In `enforce`: `write_file` denied;
  `edit` allowed only on files read this session (`post_tool` on `read_file` records
  them), at most 1 file per turn and 20 changed lines; shell tools limited to the
  read-only allowlist (reuse the tested `parent-gate.mjs` tokenizer/allowlist, re-keyed
  to the new config) plus `git add … && git commit …` bookkeeping; two steers
  (`agents.*` message/interrupt tools) in a turn unlock editing for that turn.
  Subagents (`parent_session_id` set) are never gated. `warn` emits a
  `system_message` only; `off` passes. Cross-call state lives in `PLUGIN_DATA` keyed by
  session/turn. Hook runtime errors fail open.
- **R6 — `!direct` on Vibe.** Case-insensitive prefix on the user prompt; the
  `pre_agent` hook strips it via `prompt` rewrite and writes a one-shot marker
  (`PLUGIN_DATA`, session+turn) that the guardrail hook consumes once. Single-turn
  bypass of the **parent guardrails only** — not of reserve locks or the commit gate.
- **R7 — Vibe loop breaker (`pre_tool`).** 3 identical tool calls within a 40-tool
  window → deny with reason, at most 1 block per turn, separate from the settle budget;
  pi's thresholds. State in `PLUGIN_DATA` per session/turn.
- **R8 — Vibe reserve locks.** `reservations` in config maps path globs to a holder id.
  Heartbeat files with TTL live under the git common dir (`git rev-parse
  --git-common-dir`, e.g. `.git/vibe-locks/`). `pre_tool` refuses `write_file`/`edit`
  on a path reserved by another live session and names the holder; a config `override`
  flag is the escape hatch (pi's `override` action has no Vibe tool surface).
- **R9 — Vibe commit gate (`pre_tool` + `post_agent`).** When `verification.command` is
  configured, the settle `post_agent` hook runs it and writes a timestamped marker in
  `PLUGIN_DATA`; `pre_tool` on `git commit` / `git push` / `gh pr create` / `gh pr
  merge` denies unless a marker exists that is newer than the last recorded edit
  (`post_tool` tracks edits). The reviewer half stays advisory (subagent completion is
  not hook-detectable).
- **R10 — Vibe settle hook (`post_agent`).** Runs `verification.command` at each settle
  when configured and denies on failure; Vibe's 3-denials-per-turn budget is the
  `attemptCap` analog. No subagent-parking (not hook-detectable).
- **R11 — Vibe `/delegation` skill.** User-invoked skill in the plugin implementing
  `/delegation enforce|warn|off|status`: reads/writes the user and project config files
  and prints the effective mode plus active reservations — the same UX as pi's
  `/delegation`.
- **R12 — presence stays pi-only.** `orchestrator_workspace` join/leave/peers and peer
  messaging are not ported; Vibe's `/sessions` page already shows open sessions per
  folder. Reserve locks (R8) do port.
- **R13 — tests.** pi: delete the wave suites, keep every other
  `.pi/extensions/subagent/test/*.test.ts` suite green (incl. `checks-parity`, which
  ties the AGENTS.md Tests list to CI). Vibe: one `node --test` suite per new hook in
  `vibe-plugin/tests/` (stdin-payload fixtures, like the existing gate suites), a
  red-green proof for the parent guardrail, and a live smoke against a fixture project.
  `python3 scripts/validate.py`, the changelog-structure tests, and
  `node --test vibe-plugin/tests/*.test.mjs` (CI line in `checks.yml`) all stay green.
- **R14 — docs.** Rewrite `vibe-plugin/README.md` and `docs/harness/vibe.md` around
  delegation + the new hooks/config (no waves), update the `docs/harnesses.md` matrix,
  `AGENTS.md`, `README.md`, and CHANGELOG `## Unreleased`.

## Non-goals

- No scripted `vibe -p` driver; no wave revival in any form; no keeping the ticket
  parser as dead code.
- `to-tickets` stays as a generic planning skill (only its `/orchestrate` pointers
  change); the other 31 shared skills are untouched.
- No Vibe port of the typed event bus, advisor, workspace presence/messaging, or
  reviewer-completion detection — in-process concepts with no hook surface.
- No change to pi delegation defaults, role→model routing, or the repo's report-only
  gate (R2). No opencode-go wiring. No changes to `scripts/install.sh` beyond what the
  plugin rename-free restructure requires (it keeps installing `vibe-plugin/`).

## Constraints

- Vibe hooks are stateless shell scripts: all cross-call state goes to `PLUGIN_DATA`
  (session/turn-scoped) or the git common dir (locks); payload → stdout-decision is the
  only wire protocol. Hook errors fail open.
- The plugin is installed globally (`~/.vibe/plugins/my-agent-vibe`), so
  enforce-by-default gates **every** Vibe session; the escapes are `mode: warn|off` in
  user/project config and `!direct` per turn. This is the intended owner decision
  (pi parity), not an accident.
- Project-level `.vibe/` config requires a trusted folder.
- pi's `package-manifest` test requires every extension/skill to stay listed; removing
  wave files must keep `.pi/extensions/orchestrator/index.ts` the single listed entry.
- CHANGELOG structure tests: `## Unreleased` stays an H2 on top, newest major only.
- Work happens on a feature branch off `dev`; `main` is releases only.

## Design decisions

- **Delete, don't hide, the wave.** The wave and the Pragmatic Orchestrator shared a
  home (`orchestrator` extension, `vibe-plugin`); keeping an unwired parser or command
  would be dead code the manifest/parity tests still have to justify. The ticket
  frontmatter contract disappears with it; `to-tickets` remains as generic planning.
- **Vibe enforcement = hooks + pinned agent profiles.** Vibe offers no in-process
  surface (no `setActiveTools` equivalent, no event bus, no locks), so the only
  deterministic mechanism is deny/rewrite at `pre_tool`, context injection at
  `pre_agent`, and deny-and-retry at `post_agent`. Role→model routing on Vibe is done
  by the profiles' pinned `active_model`, not by patching spawns.
- **Reuse the tested parent-gate logic.** `parent-gate.mjs`'s shell tokenizer,
  read-only allowlist, and child exemption passed 47/47 tests + a live smoke; it is
  re-keyed from `.vibe/wave.json` to `.vibe/orchestrator.json` instead of rewritten.
- **Default `enforce` (pi parity) over opt-in.** The owner wants delegation enforced
  deterministically; control is preserved per turn (`!direct`) and per project/session
  (`warn`/`off`), not by making enforcement opt-in.
- **Locks hard-refuse with the holder named**, plus a config `override` — pi's
  reserve is advisory-but-refusing with an override *action*; Vibe hooks have no tool
  surface, so the override moves to config.
- **Commit gate on Vibe is verify-marker only.** Hooks cannot observe subagent
  completion (spawn returns async), so the review half of pi's post-edit gate does not
  port deterministically; reviewers stay read-only and advisory via `/delegation`.

## Test seams

- **Hook wire protocol** (Vibe): JSON event payload on stdin → `decision` JSON on
  stdout, exit 0 — the same seam the existing `commit-gate`/`verify-gate`/
  `parent-gate` suites use with fixture directories; one `node --test` suite per new
  hook, plus a red-green pass (neuter the hook → covering tests go red → restore →
  green) and a live smoke in a fixture project.
- **pi extension suites**: existing `node --test .pi/extensions/subagent/test/*.test.ts`
  glob, minus the deleted wave suites; `orchestrator-delegation.test.ts` and friends
  prove the generic orchestrator is untouched. `checks-parity.test.ts` keeps AGENTS.md
  Tests and CI in lockstep.
- **Manifest/structure**: `package-manifest.test.ts`, `changelog-structure.test.ts`,
  `python3 scripts/validate.py`, and `node tools/skills-index.mjs --check` catch
  leftover wave references in manifests, CHANGELOG, and the README skill index.

## Acceptance criteria

- [ ] `grep -rn "orchestrator_wave\|/orchestrate\|wave\.json"` over `.pi/`, `skills/`, `docs/harness*/`, `AGENTS.md`, `README.md` returns no live references (CHANGELOG history excepted).
- [ ] pi: `node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts` green without any `orchestrator-wave*` file; `/delegation`, `/gate`, loop, advisor, locks, event bus tests unchanged and passing.
- [ ] `vibe-plugin/` contains no wave artifacts (`grep -ri "wave" vibe-plugin/` clean), `plugin.json` is `my-agent-vibe` `0.3.0`.
- [ ] Vibe hooks behave per R5–R10 in a fixture project: main-session `write_file` denied / child allowed; edit caps and steer-unlock work; `!direct` bypasses once; 4th identical tool call denied; foreign-held reservation refused with holder named; commit denied without a fresh verify marker and allowed with one; settle hook runs `verification.command`.
- [ ] `/delegation` skill present, `user-invocable`, and `status` reports effective mode.
- [ ] `node --test vibe-plugin/tests/*.test.mjs`, `python3 scripts/validate.py`, changelog-structure tests, `checks-parity`, `skills-index --check` all green; CI command unchanged.

## Verification

```bash
# pi side
node --test --test-concurrency=8 .pi/extensions/subagent/test/*.test.ts
node tools/branch-base.mjs
grep -rn "orchestrator_wave\|/orchestrate" .pi/extensions docs/harness AGENTS.md README.md skills/ || echo "no wave refs"

# vibe side
node --test vibe-plugin/tests/*.test.mjs
python3 scripts/validate.py
node --test .pi/extensions/subagent/test/changelog-structure.test.ts
node --test .pi/extensions/subagent/test/checks-parity.test.ts
node --test .pi/extensions/subagent/test/package-manifest.test.ts
node tools/skills-index.mjs --check
# live hook smoke in a fixture project: pipe pre_tool/pre_agent/post_agent payloads
# into each new script and assert deny/allow JSON (pattern of the parent-gate smoke)
```

## Open assumptions

- `PLUGIN_DATA` is writable and session-scoped for plugin hooks (per the Vibe docs);
  confirm with a probe hook during implementation. Risk: low — fallback is a state dir
  under the git common dir like the locks.
- The qualified `tool_name` values for `agents.spawn` / send / interrupt as they appear
  in hook payloads (assumed `agents.*`) — discover from a real payload in a smoke test.
  Risk: low; only affects steer counting in R5.
- Hook payloads reliably carry `turn_id` and `parent_session_id` (documented in the
  Vibe wire protocol). Risk: low.
- `verification.command` runs in the project cwd within the hook timeout (300 s for
  `post_agent`). Risk: low; long suites can raise the hook timeout in `hooks.toml`.
