# Changelog

Versions are git tags. This repository is not published to npm.

Older releases are read from their tags with `git show vX.Y.Z:CHANGELOG.md` and are not kept in this file.

## Unreleased

Added:

- **Port of advanced-harness-engineering v3.1.0 pi-side features.** Brought in
  the RPC subagent rewrite (`.pi/extensions/subagent/`: `pi --mode rpc`
  supervision replaces tmux polling, plus the Live Inspector overlay, the
  attach CLI, and the subagent TUI rendering redesign), the orchestrator
  capability policy engine (`.pi/extensions/orchestrator/policy.ts` and its
  shared shell-wrapper/path-hardening), and the session-cost footer extension
  (`.pi/extensions/session-cost/`), with their specs (`docs/specs/`) and tests.
  The fork's Copilot CLI layer (top-level `extensions/`, `agents/`, `hooks/`,
  `orchestrator_guard/`, `.claude-plugin/`) was deliberately not ported.

Removed:

- **The `jira` extension.** Dropped `.pi/extensions/jira/`, its test, and every
  manifest, doc, and prose reference (`package.json`, `extension-load.test.ts`,
  `codemode-catalog.test.ts`, `README.md`, `AGENTS.md`, `docs/harnesses.md`).
  The extension count drops from 13 to 12; the Jira integration was a fork-era
  feature that this port does not ship.
- **The Mistral Vibe plugin layer.** `vibe-plugin/`, `docs/harness/vibe.md`, its
  spec and tickets, the `seed-vibe.sh` devcontainer kit and its tests, the
  `mistral-vibe` version-pinning subject, and every Vibe reference in prose,
  manifests, CI, and scripts. The pi harness is now the only runtime this repo
  ships.

Changed:

- **The release workflow now publishes a GitHub Release from the tag.** Step 4 of
  the release workflow in `AGENTS.md` now runs `gh release create vX.Y.Z --title
  "vX.Y.Z" --notes-file <notes>` right after the tag is pushed, where `<notes>` is
  a temp file holding the tag's own `CHANGELOG.md` section — the block from the
  `## vX.Y.Z — <date>` heading to the next `## ` heading, heading excluded. The
  release matches the existing v2.2.1/v2.2.2 format: name = bare tag, body = that
  section's content, not a draft, not a prerelease. Docs-only change: `AGENTS.md`
  release workflow step 4, the local-adaptation line in
  `skills/update-changelog/SKILL.md`, and the release rows in
  `docs/harness/workflow-schema.md`.

## v2.3.0 — 2026-11-30

Changed:

- **R1 — soft first offense per rule per turn, on both harnesses.** Spec:
  `docs/specs/2026-11-29-delegation-roundtrip-reduction.md` (ticket 02); pi:
  `.pi/extensions/orchestrator/delegation.ts` / `delegation-runtime.ts`, Vibe:
  `vibe-plugin/ai.mistral.vibe/scripts/parent-gate.mjs`. In `enforce` mode the
  first violation of a given parent rule in a turn — direct `write`, edit of an
  unread file, the edit-line cap, the edit-file cap, or (pi) the discovery
  budget — is now allowed once with a steering warning naming the role to
  delegate to, instead of costing a denied roundtrip whose only lesson is
  "delegate"; the second same-rule violation in the same turn hard-denies with
  the same role-routing reason as before. The new `softFirstOffense: true`
  default ships in both config loaders (`false` restores the hard deny on the
  first offense); `warn`, `off`, and `!direct` turns are unchanged.

- **R2 — the parent edit cap is now 2 files within a per-turn 20-line total, on
  both harnesses.** Spec as above (tickets 03 and 08); same files as R1.
  `maxEditedFilesPerTurn` defaults 1 → 2 and the cap is a combined budget: up
  to 2 files per turn *and* up to `maxEditLines: 20` changed lines as a
  **per-turn total across those files** — a cumulative accumulator reset per
  user prompt, enforced together with the distinct-file count (ticket 08; before
  it, only each single edit was line-checked) — so a two-file 10-line fix stays
  in the parent while a third file or the line-total overflow still delegates
  to `coder`. `maxEditLines` still bounds each single edit as well, and the line
  budget itself was not the blunt part, so its value is unchanged.

- **R3 — the pi discovery budget refills once per turn on reclassification
  (pi-only).** Spec as above (ticket 04);
  `.pi/extensions/orchestrator/delegation-runtime.ts`. When the turn is
  reclassified mid-turn (e.g. `implement` → `debug`), the discovery count now
  resets once per turn to the new mode's budget (`discoveryReclassifyRefill:
  true`, the new pi default) instead of burning out mid-task; after the refill
  is spent, exceeding the budget still blocks and routes discovery to
  `explore`. Vibe has no discovery budgets, so its loader accepts the key for
  schema parity and leaves it inert at `false`.

- **R4 — pi settlement parks on live subagent runs by default (pi-only).**
  Spec as above (ticket 05); `.pi/extensions/orchestrator/gate.ts` +
  `delegation-runtime.ts`. With live delegated runs at `agent_before_settle`,
  `block.waitForSubagents` now defaults to `true`: the gate parks cleanly
  without spending a `settleAttemptCap` attempt and wakes the parent
  (`orchestrator-resume`) when the last live run settles, instead of burning up
  to 2 attempts while the child is still running. An explicit
  `waitForSubagents: false` preserves the old blocking behavior. Vibe has no
  subagent-run tracking, so the shared-schema key is accepted there for parity
  and inert at `false`.

- **R5 — a failing Vibe guardrail hook now says so, once per session
  (Vibe-only).** Spec as above (ticket 06);
  `vibe-plugin/ai.mistral.vibe/scripts/lib/state.mjs`. All nine hooks were
  already fail-open — a broken hook must never trap the session — but the
  failure was silent, so enforcement could degrade without anyone noticing. A
  guardrail hook error (parent gate, loop breaker, reserve lock, commit gate,
  settle verify) now records one session-level degradation notice in
  `PLUGIN_DATA` and surfaces it as a `system_message` naming the degraded
  guardrail; the gated action still proceeds, so fail-open safety is unchanged.
  pi's settlement gate keeps failing open silently — the notice is Vibe-only.

- **Docs and examples track the shipped defaults** (ticket 07):
  `docs/harness/extensions.md`, `docs/harness/vibe.md`,
  `docs/harness/subagents.md`, `vibe-plugin/README.md`, and
  `.pi/extensions/orchestrator/orchestrator.example.json` now state the new
  defaults (`softFirstOffense: true`, `maxEditedFilesPerTurn: 2`,
  `discoveryReclassifyRefill: true`, `block.waitForSubagents: true`) and the
  parity notes: discovery budgets and settle-parking are pi-only
  (`discoveryReclassifyRefill` / `block.waitForSubagents` accepted-but-inert on
  Vibe at `false`), the fail-open degradation notice is Vibe-only, and the
  pi/Vibe defaults diff over every behavior-shared key is empty.

- **Ticket 08 final-review fixes** (spec as above; findings:
  `docs/specs/tickets/delegation-roundtrip-reduction/08-review-findings.md`).
  F1 shipped the R2 per-turn line total for real on both harnesses: pi
  `delegation.ts` tracks `editedLinesThisTurn` (reset in `resetTurnCounters`,
  checked in `evaluateParentWrite` together with the file count) and Vibe
  `parent-gate.mjs` tracks `turn.editedLines` in the per-turn state — both
  layered under R1's warn-once, so the first line-cap offense of a turn warns +
  steers and the second hard-denies routing to `coder`, while `maxEditLines`
  still bounds each single edit. F2 aligned the injected pi delegation section
  to the cumulative wording without growing it. F3 updated the plugin
  `delegation` SKILL.md schema example and defaults to the shipped keys
  (`maxEditedFilesPerTurn: 2`, `softFirstOffense: true`,
  `discoveryReclassifyRefill: false`, `block.waitForSubagents: false`). F4
  removed pi's inert `DelegationBlockConfig`: the top-level `block` of
  `.pi/orchestrator.json`, owned by the gate config, is now the single
  effective path, and a `block` key inside a delegation layer is rejected with
  a warning instead of silently accepted (Vibe keeps its inert parity key,
  documented in `vibe-plugin/README.md`). F5 amended spec AC5: the R5
  fail-open degradation notice is best-effort once per guardrail per session
  under normal state operation and may repeat if the state layer itself fails
  open.

- **Ticket 09 second-review fixes** (spec as above; findings:
  `docs/specs/tickets/delegation-roundtrip-reduction/09-second-review-findings.md`,
  PR #254). A second independent review of the wave rejected it on one HIGH
  finding plus three documentation amendments, all fixed here: F1 (HIGH) moved
  the wave's changelog entries out of the already-released
  `## v2.2.1 — 2026-11-29` section into `## Unreleased`, where
  `skills/update-changelog` puts unreleased work, leaving v2.2.1
  byte-identical to its tag; F2 synced ticket 07's body status to `done` to
  match its frontmatter and the sibling tickets; F3 amended the spec
  Constraints to the shipped reality — on pi `block.waitForSubagents` lives
  only in the top-level `block` (the gate config) after ticket 08/F4 removed
  the delegation-side mirror, and on Vibe `discoveryReclassifyRefill` and
  `block.waitForSubagents` are accepted-but-inert at `false` (pi defaults them
  `true`); F4 amended ticket 01's AC with the accepted deviation that pi's env
  layer (`PI_ORCHESTRATOR_DELEGATION`) carries `mode` only, the new keys being
  accepted at the global and project layers. Docs-only, no behavior change —
  the correctness edge cases the review deliberately left open (the unbounded
  warned edit, the failed-edit refund, Vibe's `delegation.block` warning) stay
  open.

## v2.2.2 — 2026-11-30

Fixed:

- **Nested stale managed links are migrated too (#252, `scripts/install.sh`,
  `scripts/test.sh`, `docs/harness/vibe.md`).** One earlier layout nested the
  checkout one level deeper inside the vibe root, so a link through
  `/opt/agent-setup-vibe/my-agent-setup/...` (skill or plugin, live or
  dangling) carries one extra directory component before the managed subpath
  and was refused without `--force` even though this installer had made it.
  The stale-link allowlist now also accepts that exact nested shape — for
  the `/opt/agent-setup-vibe` root only, the layout that actually nested the
  checkout; the same `my-agent-setup` level under `/agent-setup-vibe` or
  `/opt/pi-packages/my-agent-setup-*` is not an old layout's link. A
  look-alike name (`my-agent-setup-evil`) and anything deeper than that one
  nested level still keep the foreign-entry refusal. Pinned red-first by
  dangling, live, and negative-control cases in `scripts/test.sh`, which now
  also assert that a refused install leaves both original links untouched,
  and that provisioning a taken nested leaf never chowns the vibe root nor
  writes into the leaf.

## v2.2.1 — 2026-11-29

Added:

- **A version-policy gate for the resolve/version kit (#250)
  (`.devcontainer/assert-agent-version-record.sh` +
  `assert-agent-version-record.test.sh`, `.devcontainer/Dockerfile`,
  `.devcontainer/postCreate.sh`, `AGENTS.md`,
  `.github/workflows/checks.yml`, `docs/harness/vibe.md` §6).** A `latest`
  policy may differ from its record — the record froze one resolution at
  build time and the registry has moved on since — but an exact policy must
  equal the resolved record, and a missing, empty, or whitespace-only file
  fails loudly naming the file. The Dockerfile's pi and Vibe install layers
  run it on each copied version + record pair before installing, and
  postCreate runs it for all three records before seeding, so a pin moved
  without re-running the resolver fails the build or the container start
  instead of shipping a mixed-release setup. The helper joins the §6 vendored
  kit.

Fixed:

- **The Vibe ladder's frontier roles go back to `zai-glm-5-3` (#250)
  (`vibe-plugin/ai.mistral.vibe/agents/reviewer.toml`,
  `security-reviewer.toml`, `.devcontainer/seed-vibe.sh`,
  `vibe-plugin/tests/agent-profiles.test.mjs`, `vibe-plugin/README.md`,
  `docs/harness/vibe.md`, `docs/harnesses.md`).** Spec
  `2026-11-29-mistral-vibe-harness.md` R7 is authoritative again: the parent
  default seeded into a fresh container and the `reviewer` /
  `security-reviewer` profiles pin `zai-glm-5-3`; `coder`
  (`mistral-medium-latest`) and `explore` (`deepseek-v4-1-flash-1017`) are
  unchanged. The seeder still only writes `active_model` when the key is
  absent, so an existing pin inside a container is never clobbered, and the
  offline seeder suite pins the restored default.

- **The §6 kit recipe's stale claim that no release tag carries
  `vibe-plugin/` is corrected (#250, `docs/harness/vibe.md`).** `v2.2.0` ships the
  plugin, so the default newest-tag resolution for `my-agent-setup.version`
  is the correct pin as-is.

- **Stale managed links from prior install layouts are migrated instead of
  refused (#250, `scripts/install.sh`, `scripts/test.sh`,
  `.devcontainer/seed-vibe.test.sh`, `docs/harness/vibe.md`).** Layouts
  before the checkout-based one linked the Vibe plugin and the skills
  through absolute roots — `/agent-setup-vibe`, `/opt/agent-setup-vibe`,
  `/opt/pi-packages/my-agent-setup-*` — and a re-run refused those links
  without `--force` even though this installer had made them. A narrow
  allowlist now migrates exactly the links whose recorded target has the
  managed shape (`<root>/vibe-plugin`, `<root>/skills/<name>`), live or
  dangling, leaving the old layout's files untouched; any other link at the
  same names is still refused without `--force`. Pinned red-first by live,
  dangling, and foreign-link cases in `scripts/test.sh` and an end-to-end
  stale-plugin case in `seed-vibe.test.sh`.

- **The self-tests clean up only the stale roots they created (#250,
  `scripts/test.sh`, `.devcontainer/seed-vibe.test.sh`).** The live
  stale-link case reused — and on exit removed — a fixed
  `/opt/pi-packages/my-agent-setup-stale-test` path, so a directory that
  already existed there (a real package, another run's leftover) was
  destroyed with the test's own work. The stale root is now unique to the
  invocation — the case cannot live under `$WORK`, because the installer
  recognises a stale link by its absolute target — and is tracked as owned
  only when the run created it, so a pre-existing root is declined, never
  written to, and never removed; a regression guard proves a canary in a
  pre-existing root survives provisioning and cleanup. The seeder suite's
  stale-plugin fixture, which hangs on a real dangling symlink, is skipped
  on Windows/Git Bash like the other symlink-dependent cases.

- **The self-test's stale-root provisioning no longer has a
  check-then-create race (#250, `scripts/test.sh`).** `provision_stale_root`
  tested `[ -e ]` and then ran `mkdir -p`, so a competitor — a concurrent
  run, a leftover — that created the root inside that window made
  `mkdir -p` succeed on the competitor's directory, the run marked it
  owned, and cleanup destroyed a foreign path and everything in it. The
  shared parent is provisioned first (created with `mkdir -p` if absent,
  made writable with a sudo `chown` where needed and restored to its
  original owner on release, so the rest of the run stays untouched), and
  the unique leaf is then created with plain `mkdir`, whose success is the
  same atomic act as marking ownership: a lost race is an `EEXIST`
  decline, and a path this run did not create is never claimed, written
  to, or removed. A deterministic regression guard races a stub `mkdir`
  that always lets the competitor win the window before the real `mkdir`
  and proves the competitor's canary survives provisioning and cleanup.

## v2.2.0 — 2026-11-29

Added:

- **The Vibe plugin ships in the repository (`vibe-plugin/`), with its test
  suites wired into the AGENTS.md Tests list and CI.** The tested scratch
  prototype at `~/.vibe/plugins/my-agent-vibe` was the only copy of the
  orchestrator's Vibe port — one `rm` away from being gone, invisible to every
  check this repo runs, and out of date the moment a role or gate changed. It
  is now a sanctioned repo component (v0.3.0): the Agent Plugins 1.0 manifest
  with the `ai.mistral.vibe` extension, the user-invoked `/delegation` skill,
  the four role subagent profiles pinned to the Mistral-hosted model ladder
  (reviewer and security-reviewer on `mistral-large-latest`, coder on
  `mistral-medium-latest`, explore on `deepseek-v4-1-flash-1017`), and nine
  fail-open delegation hooks enforcing the Pragmatic Orchestrator (see the
  Changed section). The prototype's 18 standalone checks became `node --test`
  suites in the repo's own style (`vibe-plugin/tests/`, now 59 tests over the
  config schema, every hook's deny/allow/fail-open matrices, the
  agent-profile document contract, and a live smoke in a fixture project), so
  drift between the plugin and its contract now fails a build instead of a
  session in production. Every profile also carries the
  `schema_version = 1` the CLI's agent-document parser requires: the first
  oracle host smoke (mistral-vibe 3.1.5) silently dropped all four profiles
  without it — every delegation would have dispatched with no roles — and
  `agent-profiles.test.mjs` pins the key whitelist, required fields, types,
  and length caps the CLI enforces plus the ladder pins per role.

- **`install.sh --vibe` sets up Mistral Vibe end to end
  (`scripts/install.sh`, `scripts/test.sh`, `instructions/AGENTS.md`).** One
  destination flag instead of a pile of per-piece wiring: the skills into
  `~/.agents/skills` through the existing `--user` machinery, the managed
  routing block refreshed in `~/.vibe/AGENTS.md`, the plugin linked into
  `~/.vibe/plugins/my-agent-vibe` (a junction on Windows — junctions need no
  elevation and read back through `readlink` like symlinks, and link and
  target go to `cmd //c mklink //J` as separate arguments because the
  single-string form fails on paths with spaces; a symlink elsewhere;
  `--copy` as the fallback), and the CLI installed with
  `uv tool install --python 3.14 mistral-vibe` when `vibe` is not on PATH
  (uv itself installed from its official script on Linux/macOS; on Windows
  the run prints the PowerShell one-liner to run by hand instead; retried
  without the pin when the local uv cannot provide Python 3.14). Re-runs are
  idempotent, `--uninstall` removes exactly what was installed and leaves
  foreign entries alone, and the CLI itself stays. Eight roundtrip cases in
  `scripts/test.sh` pin every part — install, the no-op plugin re-run, the
  pinned uv invocation and its unpinned retry, the no-CLI dry-run, foreign
  plugin protection with `--force` backup, the uninstall roundtrip, and the
  `--copy` roundtrip — asserting through file contents rather than link
  types, so they hold on symlinks, junctions, and copies alike.

- **The canonical resolve/version/seed kit for agent devcontainers
  (`.devcontainer/resolve-agent-versions.sh` + `.test.sh`,
  `.devcontainer/seed-vibe.sh` + `.test.sh`, the three
  `.devcontainer/<subject>.version` files).** One version file per subject — `pi-cli`,
  `mistral-vibe`, `my-agent-setup` — each a single line, `latest` or an
  exact pin. The resolver runs at build time (devcontainer.json's
  `initializeCommand`) and records each resolution in a gitignored
  `<subject>.resolved` next to its version file, where the Dockerfile
  copies it from so a changed resolution invalidates the cached install
  layer; the three records commit together or not at all, so a failed run
  never mixes fresh and stale records, and a successful re-run rewrites
  byte-identical records. `latest` is the recorded registry query per
  subject (npm dist-tags for the pi CLI, PyPI's package document for
  mistral-vibe, the newest stable `vX.Y.Z` tag of this repository), an
  exact pin stays offline and deterministic, and junk from either side
  fails loudly, naming the file. The seeder makes a `VIBE_HOME` usable
  idempotently at postCreate — `install.sh --vibe` from the checkout, the
  R7 parent default in `config.toml` only when the key is absent, trust
  for the workspace folder in Vibe's own `trusted_folders.toml` form —
  and refuses to run against a home that is not `$HOME/.vibe`, rather
  than silently splitting state across two homes. Both halves carry
  offline sh test suites (fake registries, a fake repo and HOME), wired
  into the AGENTS.md Tests list and CI in order. Vendored per project
  rather than single-sourced from a clone: the initializeCommand and
  Dockerfile-time steps cannot depend on the very repository that
  provides them, and the records are what make latest-tracking
  explainable after the fact.

- **This repository's devcontainer runs Mistral Vibe beside pi
  (`.devcontainer/Dockerfile`, `docker-compose.yml`, `devcontainer.json`,
  `postCreate.sh`).** The image installs the recorded `mistral-vibe`
  release through uv, with every directory the installer would take from
  `$HOME` relocated into `/usr/local` and `/opt` — the build runs as root,
  so uv's defaults would bury the CLI under `/root`, invisible to the
  `vscode` user the container runs as — and asserts `vibe --version`
  equals the record, mirroring the pi layer's assertion.
  `VIBE_HOME=/home/vscode/.vibe` sits on a second private named volume
  (`my-agent-setup-vibe-config`, explicitly named like the pi one so a
  repo rename cannot silently repoint it) holding config, sessions, and
  trust — and, one deliberate difference from the pi volume, never
  credentials: Vibe reads provider keys from the process environment, so
  `MISTRAL_API_KEY` arrives through `containerEnv` from the devc env file
  and no auth file exists in the image, the volume, or any committed file.
  postCreate repairs the volume's ownership before anything writes into
  it (a first-run volume can arrive root-owned and the first write would
  die `EACCES` under `set -e`, aborting setup before the chown that fixes
  it), then runs the seeder; a seeding failure is fatal, because a
  container without the skill set and the plugin is not "partially
  ready" — it is the acceptance failing.

- **The shared skills carry Vibe annotations beside the pi notes
  (`skills/`, `README.md`).** Sixteen skills the porting scan flagged
  gained short `(Vibe: …)` equivalents rather than pi-only prose: the
  eight user-invoked skills spell both invocation syntaxes in their
  descriptions (`pi: /skill:name`, `vibe: /name`), `add-model` and
  `native-web-search` are marked pi-harness-specific (Vibe models live
  in its config, not a provider extension; Vibe ships a web search
  connector), and prose touching pi tools, `PI_*` env vars, or `.pi/`
  paths gained Vibe equivalents (session storage under `~/.vibe` for
  `handoff`/`recall`, `teach`'s learning root, `librarian`'s
  `LIBRARIAN_CACHE_ROOT`, `implement-spec`'s `start_session` worktrees).
  No frontmatter keys were added: direct evidence settled that Vibe
  resolves `/name` for user-invoked skills without a `user-invocable`
  flag, so `scripts/validate.py`'s `ALLOWED_KEYS` stays untouched and CI
  stayed green throughout. The README's generated skill index was
  re-rendered from the changed descriptions (`tools/skills-index.mjs`).

- **The Vibe path is documented end to end (`docs/harness/vibe.md`,
  `docs/harnesses.md`, `docs/harness/extensions.md`, `README.md`).** A new
  harness deep dive covers installation (`install.sh --vibe`, the
  junction/symlink/`--copy` link mechanics, uv + CLI), delegation usage
  (`/delegation` modes, the `.vibe/orchestrator.json` schema shared with pi's
  `.pi/orchestrator.json`, `!direct`, the nine fail-open hooks and the
  3-denies-per-turn budget, how the role profiles spawn), the
  Mistral-hosted model ladder, the ssh+tmux workflow (the TUI's mouse
  capture and its Shift/copy-mode escape hatches, `COLORTERM` where pi
  needs `PI_TRUE_COLOR`), this repository's container story, and the kit
  recipe for adopting another project — lol-dataset named as the next
  candidate, and the note that the vibe-side agent-setup source pin
  upgrades to the resolved release tag once the Vibe work ships in a
  release, because no tag contains `vibe-plugin/` yet. The harness
  matrix gains the Vibe coverage (install, all 32 skills with the two
  pi-only ones marked, the plugin components, and the known limits — no
  pi extension code, no in-process event bus/advisor/locks on Vibe), `extensions.md`'s
  other-projects paragraph now describes the kit that supersedes the old
  `pi-agent-setup.version` + `PI_AGENT_SETUP_TAG` mechanism, and the
  README's Quick Start gains the one-command Vibe install.

Removed:

- **The ticket-wave engine is gone from both harnesses; the Pragmatic
  Orchestrator is the only orchestration.** On pi, `/orchestrate`, the
  `orchestrator_wave` tool, the wave state machine, ticket-graph parser and
  ladder, the `block.wave` gate condition and wave-aware commit blocking are
  deleted (`.pi/extensions/orchestrator/wave*`, four wave test suites), and
  docs/specs/skills pointers now describe `/delegation`, `!direct`, `/gate`,
  the loop breaker, the advisor, the workspace/reserve locks and the typed
  event bus — which are all unchanged. On Vibe, the `/orchestrate` skill, the
  frontier calculator, the `.vibe/wave.json`-keyed gates and the demo ticket
  set are deleted from `vibe-plugin/`. The wave spec
  (`docs/specs/2026-11-24-orchestrate-tiered-subagent-dispatch.md` + tickets)
  is removed; `to-tickets` stays as a generic planning skill. Spec:
  `docs/specs/2026-11-29-no-waves-pragmatic-orchestrator-only.md`, tickets
  under `docs/specs/tickets/no-waves-pragmatic-orchestrator-only/`.

Changed:

- **The Vibe plugin enforces Pragmatic Orchestrator delegation
  deterministically, armed by config instead of a wave state file
  (`vibe-plugin/ai.mistral.vibe/hooks.toml`, nine hooks under
  `ai.mistral.vibe/scripts/`, `node --test` suites per hook plus a live smoke,
  59 plugin tests).** Project `.vibe/orchestrator.json` layers over user
  `~/.vibe/orchestrator.json` (project wins) and mirrors pi's keys;
  `delegation.mode` defaults to `enforce`. In enforce mode a `pre_tool` hook
  denies the main session's `write_file`, caps `edit` to files read this
  session at one file and 20 changed lines per turn (two subagent steers
  unlock the turn), and limits shell tools to a read-only allowlist plus
  `git add ... && git commit ...` bookkeeping; subagent payloads
  (`parent_session_id` set) are never gated. A `pre_agent` hook strips a
  leading `!direct` and grants a single-turn bypass of the parent guardrails
  only, and appends standing orchestrator instructions in enforce mode — the
  Vibe stand-in for pi's `setActiveTools` hiding, which Vibe's hook protocol
  cannot do mid-session. Also ported: a loop breaker (4th identical call in a
  40-call window denied, one block per turn), file-based reserve locks
  (heartbeats under the git common dir, holder named on refusal, config
  override), a commit gate (commit/push/PR denied unless a verify marker
  from the settle hook is newer than the last edit), and a `post_agent`
  settle hook running `verification.command` with Vibe's 3-denies-per-turn
  budget as the `attemptCap` analog. All hooks fail open on error; state
  lives in `PLUGIN_DATA` and the git common dir.

- **The Vibe-side model ladder moves the frontier roles to
  `mistral-large-latest` (`vibe-plugin/ai.mistral.vibe/agents/reviewer.toml`,
  `security-reviewer.toml`, `.devcontainer/seed-vibe.sh`,
  `vibe-plugin/tests/agent-profiles.test.mjs`, `vibe-plugin/README.md`,
  `docs/harness/vibe.md`).** The parent session default seeded into a fresh
  container and the `reviewer` / `security-reviewer` subagent profiles now pin
  `mistral-large-latest` instead of `zai-glm-5-3`, so the orchestrating model
  and the independent review roles share one frontier model; `coder`
  (`mistral-medium-latest`) and `explore` (`deepseek-v4-1-flash-1017`) are
  unchanged. The seeder still only writes `active_model` when the key is
  absent, so an existing pin inside a container is never clobbered, and the
  offline seeder suite pins the new default.

- **The devcontainer and CI install the recorded latest pi release instead of
  the hardcoded 1.6.1 pin (`.devcontainer/Dockerfile`,
  `.devcontainer/devcontainer.json`, `.github/workflows/checks.yml`).**
  devcontainer.json's new initializeCommand runs the resolve/version kit
  (`.devcontainer/resolve-agent-versions.sh`, ticket 05) before the build; the
  Dockerfile copies the version+resolved pair and installs the recorded
  release, asserting `pi --version` matches the record; CI resolves and
  installs the same record and runs the kit's offline sh suite
  (`sh .devcontainer/resolve-agent-versions.test.sh`, wired into AGENTS.md's
  Tests block in the same position). The `btw` mirror is refreshed against
  pi 1.7.0 in the same change: attribution is unconditional since 1.7.0
  (`isInstallTelemetryEnabled` and its `PI_TELEMETRY` override are gone, and
  `x-opencode-client` now comes from the attribution identity), so the side
  request sends the OpenRouter / NVIDIA attribution headers unconditionally
  and the drift gate pins the new reality (`.pi/extensions/btw/request.ts`,
  `CACHE.md`, `.pi/extensions/subagent/test/btw-request.test.ts`).

Fixed:

- **The repo-wide markdown link check no longer descends into `.worktrees/`
  (`scripts/validate.py`, `scripts/test.sh`).** The check walked every
  `*.md` under the checkout, and `.worktrees/` holds live, gitignored agent
  checkouts: a stale host worktree carries links that moved with its branch,
  and a live worker's `node_modules` ships upstream READMEs — so on the
  devcontainer host, where the mounted checkout keeps the host's worktrees,
  `scripts/validate.py` went red inside the container on files that are not
  this repository's documentation. The walk now skips `.worktrees/` the way
  it always skipped `.git/`, the validator's self-tests pin both sides (a
  stale-worktree link stays invisible to the gate while a broken link in a
  tracked doc still fails it), and the self-tests' repo copies tar-exclude
  `.worktrees/` so they stay hermetic on hosts that have worktrees.

## v2.1.2 — 2026-11-27

Fixed:

- **CI and the devcontainer install the pinned pi release the `btw` mirror
  targets instead of `@latest` (`.github/workflows/checks.yml`,
  `.devcontainer/Dockerfile`).** pi 1.7.0 changed `client-identity.js`
  (attribution became unconditional and `isInstallTelemetryEnabled` is gone),
  so the "mirrored pi internals have not drifted" gate went red on `@latest`
  while the mirror still matches 1.6.1. `@earendil-works/pi-coding-agent@1.6.1`
  pins its sibling packages exactly, so the pin cannot produce the mixed
  family of issue #52; moving the pin and refreshing the mirror is one change.
## v2.1.1 — 2026-11-27

Changed:

- **Promoted the vendored `advanced-harness-engineering-2.1.1` snapshot to the
  repository root and removed the vendored folder.** The root now carries the
  2.1.1 harness directly: 32 skills in `skills/` (wired through
  `.pi/settings.json` instead of `.pi/skills/`), the updated `.pi/extensions/`
  (`goal` and `review-triage` retired; orchestrator delegation runtime added),
  and the new `scripts/`, `bin/`, `docs/`, and `.agent/` layout. Kept the `pi`
  half only: dropped the Copilot CLI subsystems (`extensions/` tickets+jira,
  `agents/`, `hooks/`, `orchestrator_guard/`, `.claude-plugin/`) and their
  installer, test, CI, and doc wiring, keeping `instructions/AGENTS.md` for the
  `pi` install path. Rewrote the internal-host URLs and the package name to
  this repository (`my-agent-setup`) and adopted this changelog file; the old
  root history stays reachable through git history and its tags.

Fixed:

- **Actionable, role-accurate read-only `bash` block messages and single-command
  delegation guidance (`.pi/extensions/orchestrator/delegation.ts`,
  `delegation-runtime.ts`).** Replaced the generic `coder` redirect on blocked
  parent `bash` commands with `explainReadOnlyBashBlock`, distinguishing
  disallowed shell constructs (chaining, subshells, redirections, newlines) and
  mutating flags from mutating commands so compound or piped read-only
  discovery routes to `explore` instead of `coder`, and added explicit
  single-command guidance in `formatDelegationSection`.

- **Tightened `subagent` and `subagent_*` tool descriptions and schemas to fit
  `codemode`'s 3,000-token inline catalog budget
  (`.pi/extensions/subagent/index.ts`, `codemode-catalog.test.ts`).** Reduced
  `subagent` from 1,531 to 309 tokens alongside slimmer `subagent_*` tool
  descriptions, parameter schemas, and guidelines so `subagent` stays inside
  the default 3,000-token `codemode` inline catalog budget under
  `mode: "only"`, verified by `codemode-catalog.test.ts` regression coverage.

## v2.1.0 — 2026-11-27

Added:

- **Pi orchestration parity and token-efficiency upgrades across
  `.pi/extensions/orchestrator/` and `.pi/extensions/subagent/` (`#2`).**
  Mandatory `role` and `handoff: "fork"` gating now runs in `enforce` mode (with
  resilient sibling patching in `tasks[]` fan-outs under `warn`/`off`) so
  delegated runs cannot accidentally fork bloated parent context or bypass
  role-to-model routing. Workers launch with stripped cold-cache startup flags
  (`--no-extensions --no-skills --no-mcp --no-prompt-templates --no-themes`), a
  `PI_SUBAGENT_WORKER_EXTENSIONS` allowlist that preserves scheme specifiers
  (`builtin:`/`npm:`/`git:`/`http:`), `opencode-go` auto-inclusion, and
  per-task `skills[]` opt-in to eliminate unneeded startup prompt and tool
  overhead. Settled `subagent_wait` and `subagent_status` calls default to
  compact report-first summaries with explicit `includeOutput` and
  `includePane` opt-ins so waiting on workers does not flood the parent
  context.

- **Full Pragmatic Orchestrator persona, `codemode` runtime parity, and
  main-model review gate (`#2`).** Parent sessions receive the full Pragmatic
  Orchestrator persona with per-mode directives and branch-persisted parent
  `write` hiding across `/resume`, `/reload`, and `/tree`.
  `orchestrator_record_review` (parent-only, `codemode`-reachable) records
  direct main-model reviews alongside isolated `/review` dispatches, and
  subsequent review-eligible edits unconditionally reset `reviewVerified` so
  stale sign-offs cannot carry forward. Dedicated
  `orchestrator-delegation-runtime.test.ts` coverage verifies nested `codemode`
  (`parentToolCallId`) hook parity, validated `subagent_answer` steer-unlock,
  and live-worker settlement coordination.

- **Sanitized local Pi setup templates and symlinked ticket-set discovery
  (`#2`).** Added provider-agnostic local Pi setup documentation and example
  templates (`docs/harness/pi-local-setup.md`, `docs/harness/examples/*.json`),
  and updated `extensions/tickets/store.mjs` to discover symlinked ticket sets
  and files with canonical `realpath` deduplication and symlink-preserving
  atomic writes so shared ticket folders work across checkouts without losing
  links.

Performance:

- **Copilot CLI `orchestrator_guard` hook latency reduced by ~45–48% (`#1`).**
  Added `matcher` regex filtering on `preToolUse` and `postToolUse` to skip
  hook spawns for unguarded tools, switched hook invocation to `python3 -S`,
  replaced `@dataclass` on hot state objects with `__slots__` and lazy stdlib
  imports, and switched to dirty-checked compact JSON state writes without
  `os.fsync` plus terminal subagent pruning. `review_dirty_lines` now uses net
  diff (`git diff --no-renames --numstat HEAD` plus untracked files) and disarms
  `review_required` whenever the net diff drops back below threshold.

## v2.0.0 — 2026-11-26

Removed:

- **`/voice` (`.pi/extensions/voice/`), and everything that existed only to
  keep it running.** The dictation extension recorded audio on a phone over
  ssh, fetched the m4a back, and transcribed it through an OpenAI-compatible
  endpoint; it was the repo's only consumer of the phone, of the private-volume
  ssh key pair and `voice.json` that `.devcontainer/restore-post-rebuild.sh`
  re-created after every container rebuild, and of the `PI_VOICE_API_KEY`
  remap in `devcontainer.json`. Gone with it: the extension tree, its
  `voice.test.ts`, `.devcontainer/voice-container.md`, the restore script and
  its step in `postCreateCommand`, the `PI_VOICE_API_KEY` line, the `voice.json`
  entry in `bin/pi-agent-dir`'s copy list, the phone row and fact in the
  `devcontainer` skill, and the README's Voice section, manifest entry and
  Termux requirement. Nothing else references the chain; the last thing that
  ever pointed at it is this entry.

- **`/session-breakdown` (`.pi/extensions/session-breakdown.ts`), with its
  tests.** The vendored analytics extension is out of the `pi` manifest, the
  strict-ESM load guard and the test README. `tools/measure-session-usage.mjs`
  stays: it is an independent, read-only aggregator over the session trees,
  not part of the extension — its header now says so instead of naming a
  removed CHANGELOG entry — because the subagent fixture-trees gap it measures
  is a property of the transcript layout, not of the extension that once
  displayed it. The four LOCAL PATCH hunks and their reasoning stay reachable
  through git history and the entries below.

- **Docs swept for both removals.** Every stale reference in the living docs is
  gone: the manifest example, the duplicate-load silent list, the contents
  table, the advisor's accounting sentence and the requirements in the
  README; the dated research and ticket docs keep their history but carry a
  status note where they still asked for session-breakdown work, so no open
  ticket points at an extension that no longer exists.

- **Retired `review-triage` and `goal.ts` (`RB-1`–`RB-11`).** Removed the
  `.pi/extensions/review-triage/` extension, its tests, its event hooks, and
  `.devcontainer/pi/review-triage.json`, relocating credential lookup to
  `.pi/extensions/orchestrator/credentials.ts` for `advisor.ts`. Retired
  `.pi/extensions/goal.ts` and `goal.test.ts`, and decoupled the orchestrator
  from `activeGoalFromBranch`.

Added:

- **`/orchestrate <folder>`, and the `orchestrator_wave` tool, inside the
  orchestrator extension.** A to-tickets folder runs through tiered
  subagent waves: every ticket is triaged by a decision model into a
  complexity tier, dispatched at a `(model, thinking)` pair read from
  `wave-ladder.json`, reviewed by a frontier reviewer gate before it may commit,
  escalated on repeated failure or a crashed run, and committed serially by
  the orchestrator only after verification (with `record_commit` verifying
  the commit SHA before it is recorded). The ladder reader fails open — a
  malformed ladder falls back to the built-in reviewer gate rather than
  killing the wave — and the ticket-graph parser refuses cycles and dangling
  blockers, computes the frontier by tier precedence, and writes each
  ticket's status back byte-exactly so a status update cannot create
  spurious diffs. An active wave now blocks settlement: a `wave` gate
  condition reports unfinished tickets at settle time, blocking by default
  (`gate.block.wave` defaults to `true`, so an in-flight wave can be
  overridden with `orchestrator_override` but never silently orphaned). The
  advisory orchestrate skill that started as `.pi/skills/orchestrate` (#237)
  was folded into the extension, so the ladder, the parser, and the gates
  live where they are enforced, and four new wave test suites (ladder,
  tickets, wave, runtime) pin the state machine.

- **The wave's tier roster is live, and the orchestrator inherits the
  session's model (#238).** Tier 3 dispatches `mistral/zai-glm-5-3-flash`;
  tiers 1 and 2 stay `opencode-go/hy4-flash-free` and
  `opencode-go/deepseek-v4.1-flash`, and triage stays pinned to
  `opencode/jev-1.13-free` through the classifier channel. `MISTRAL_API_KEY`
  is forwarded to the container so tier 3 can actually run — a live probe
  of the tier-3 model returned `OK`. The parent or orchestrator inherits the
  harness's current session model, and the container settings no longer
  hardcode `defaultProvider` or `defaultModel`: the model-selection contract
  is documented in the extension instead, and a mutation proof pins the
  no-hardcoded-default guard.

- **Unified frontier review pipeline and Pragmatic Orchestrator alignment
  (`RB-1`–`RB-11`).**
  - Wave `reviewer` defaults to frontier inheritance (`inheritModel: true`,
    `thinking: "high"`), canonical `role` tags propagate across subagent
    launches, and wave active / timestamped `ready_to_commit` state
    coordinates with delegation commit and settle gates.
  - `/review` is rewired to dispatch an isolated `subagent({ role: "reviewer" })`
    via `orchestrator:subagent-dispatch`, dropping inline `sendUserMessage`
    and loop-fixing mode.
  - Parent read-only bash allowlist is expanded for `gh` inspection,
    `git merge-base`, `git describe`, and strict-allowlist `git fetch`, while
    `gh pr merge` is gated through `evaluateCompletionGate`.

Fixed:

- **The devcontainer recovers Pi state left dangling by the retired shared-state
  layout.** A private volume from that experiment still had `auth.json`,
  `models-store.json` and `models.json` symlinks pointing at `/shared-pi-state`,
  a mount that no longer exists. Pi followed those links and failed with `ENOENT`
  when even a model listing tried to read credentials; model-catalog refresh
  failed for the same reason. `postCreate.sh` now removes only dangling links to
  that exact retired location, creates mode-`600` local JSON stores when absent,
  and leaves existing credential contents untouched. Live user-managed store
  symlinks are preserved with a warning rather than making the rest of container
  setup fail. Provider credentials still come from the host environment rather
  than being copied into the volume. The container forwarding allowlist now
  includes Gemini alongside Mistral, so a
  provider key present only in the host environment is not silently omitted.

- **Subagent launches validate explicit model overrides before the child
  exists.** `--provider`, `--model` and `PI_SUBAGENT_*` overrides are checked
  against `modelRegistry` — the model must exist and its provider must have
  credentials configured — so a misspelled override fails the launch locally
  with a nameable cause instead of spawning a child that dies on its first
  model call. `tmux` subprocess calls are bounded by a 5-second
  `TMUX_EXEC_TIMEOUT_MS`, handoff transcript ownership is guarded by
  `runDirOwnsLiveTranscript` so a run directory that no longer owns the live
  transcript is not trusted, and an interrupt's teardown skips re-updating a
  run that is already cancelled. New coverage:
  `subagent-model-validation.test.ts` and
  `subagent-clean-cross-session.test.ts`.

- **Loop blocks no longer spend the settlement gate's budget.**
  `loopAttemptCap` is now separate from the settlement `attemptCap`, so a
  mid-run loop-breaker trigger cannot consume the retries a settlement gate
  needs; loop-breaker call/result records are paired by `toolCallId` and
  unresolved calls are ignored rather than miscounted.
  `scanEditVerification` recognizes `cd <dir> &&`-prefixed verification
  commands and safe reporter/verbosity flags, so a real verification is not
  undercounted as never-run; `verify.ts` truncates head/tail UTF-8-safely with
  a wider capture buffer; an untrusted project's orchestrator config warns
  instead of silently applying; and a peer message carries a `triggerTurn`.
  `orchestrator_override` and `orchestrator_wave` are exposed under
  `codemode`/`tool_search` sessions, pruning retargeted active tool names.

- **A late `/btw` stream delta can no longer resurrect `answer.md` after
  teardown.** The viewer's `appendExistingAnswer` opens `O_WRONLY | O_APPEND`
  instead of `appendFile`, so a delta or footer arriving after the file was
  deleted fails to recreate it instead of leaving a stray file behind; an
  `AbortSignal` is threaded through `startViewer`, `runTmux` and
  `openBtwPopup` so a stale launch aborts cleanly.

- **Hardened `git branch` flag parsing and modifier `--tools` handling.**
  `isSafeGitBranchArgs` treats `--abbrev`, `--color`, and `--column` as
  `--flag` or `--flag=value` only so they cannot consume a following positional
  token, and child `--tools` escalation preserves modifier syntax (`+`/`-`)
  when injecting `subagent_ask`.

Maintenance:

- **CHANGELOG.md keeps only `## Unreleased` and the newest major's
  releases; the tags are the archive.** The file reached 4,400 lines holding
  all 22 releases since v1.0.0, so every changelog edit made every subagent
  load the whole file, and parallel worktrees appending at the same
  `## Unreleased` anchor conflicted at merge time. It now carries
  `## Unreleased` plus `## v2.0.0 — 2026-11-26` (pruning `v1.17.x`), with a
  title note pointing at `git show vX.Y.Z:CHANGELOG.md` for everything older —
  nothing is lost, every removed section is still readable at its tag. The
  retention is a rule now, not a one-off: the structure test fails if a
  release of an older major appears, `AGENTS.md` orders releases that start a
  new major to delete the older sections in the same commit, and the
  `update-changelog` skill records the whole policy. Concurrent appends
  auto-merge: `CHANGELOG.md merge=union` in `.gitattributes` keeps both
  sides of two worktree branches appending to Unreleased (a local-only
  guarantee — GitHub's server-side squash merge does not run the driver,
  so a PR conflict is resolved with a local `git merge dev`), guarded by a
  test that asserts both the file text and the effective attribute. Built
  as a three-ticket wave with pinned implementer/reviewer/verifier gates;
  the tickets live in `docs/tickets/changelog-trim/`.

- **The applied change-bundle directory is gone, and the dangling docs it left
  behind landed.** The 1.9 MB harness-changes apply bundle
  (`APPLY.md`, `changes.patch`, and full `files/` copies of the tree) that
  rode in with the hardening merge under "to add" subjects — is dropped
  from the tree: it was already applied to the live files, referenced by
  nothing, and its copies had drifted from the tree they duplicated; git
  history keeps it, so nothing is lost. `docs/harness/workflow-schema.md` —
  the routing guide from trivial edit to ticket wave, which the README's
  file table points at — and `docs/tickets/changelog-trim/` — the three
  tickets the changelog-trim entry names — are committed, so no published
  pointer resolves to an untracked path.

- **Aligned skills, delegation prompt, and harness documentation
  (`RB-1`–`RB-11`).** Updated `implement`, `grilling`, `recall`,
  `worktree/references/parallel.md`, the parent delegation prompt,
  `AGENTS.md`, `README.md`, `REVIEW_GUIDELINES.md`, and `docs/harness/*` to
  match the unified review pipeline, retired extensions, and Pragmatic
  Orchestrator guardrails.
