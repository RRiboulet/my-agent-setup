# Changelog

Versions are git tags. This repository is not published to npm.

Older releases are read from their tags with `git show vX.Y.Z:CHANGELOG.md` and are not kept in this file.

## Unreleased

## v3.1.1 — 2026-12-06

Fixed:

- **The enforce-mode parent bash guard now warns once per turn for off-list
  read-only commands instead of denying.** Every off-list bash command (e.g.
  `grep -ril "FDE" /workspace --include="*.md"` or `gh repo view <repo>
  --json ...`) cost a denied frontier roundtrip whose only lesson was
  "delegate", and the denial pointed at direct `grep`/`find`/`ls` tools the
  parent session may not have loaded. A deny-by-default soft bucket — the
  pure readers `grep`/`cat`/`head`/`tail`/`wc`/`nl` (no flag in any common
  implementation writes a file or executes a command), `git ls-files`, or
  allowlisted first stages piped only to `head|tail|wc|cat` — now takes the
  R1 soft-first path —
  the first per-turn offense warns and proceeds, the second hard-denies —
  while mutating commands (`gh pr edit 21 --base dev`), disallowed constructs
  (`&&`, `||`, `;`, subshells, redirects), unclosed quotes, empty pipe stages,
  and unclassified pipe sinks (e.g. `| xargs rm`) still hard-deny on the
  first offense, so the parent shell stays read-only. Search tools with any
  exec/write capability in common implementations (`rg --pre`, `fd
  -x`/`-X`/`--exec`, `find -delete`/`-fprint*`/`-exec*`, `tree -o`,
  `less`/`more`, `ag`/`ack --pager`) never take the soft path. The refusal
  messages now lead with delegation (`explore`/`coder`) and hedge direct
  tools with
  "if your session exposes them", and `gh repo view` (safe flags, one
  positional, no `--web`) joined the read-only gh allowlist.

Maintenance:

- **Turn-ending choice questions now have a screen-space convention.** When a
  turn ends by asking the user to pick between options, a verbose closing
  message pushed the choices out of view. AGENTS.md gains an "Asking the user
  to choose" rule (short lead-in, numbered options last, nothing after the
  list) and the orchestrator's parent prompt states the same convention next
  to its clarifying-questions guidance.
- **Doc citations to todo ids are now guarded against.** Todo records under
  `.pi/todos/` are ephemeral session state, so `docs/harness/testing.md`'s
  citation of a `TODO-<id>` record pointed at one unreachable from a fresh
  checkout. The citation is replaced by the decision inline, and a new
  `todo-citations.test.ts` fails on any `TODO-<id>` citation in tracked docs
  (all tracked markdown), naming the inline-citation
  fix in its failure message.
- **The read-only bash guard's refusal now names the fix.** An
  `explore`/`research` worker whose command was blocked got a message that
  never said the pipe allowance or to split the command, costing a turn. The
  refusal now states what was rejected and what to do — single simple
  commands only (no `&&`, `||`, `;`, subshells, redirects, or pipes other
  than `| head|tail|wc|cat`), split into separate calls or use
  `read`/`grep`/`find`/`ls` instead — pinned by a new assertion in
  `orchestrator-delegation.test.ts`.
- **Extension-count prose and the load-test's own list are now tied to the
  manifest.** The extension removals kept being followed by stale prose: after
  v3.1.0, README.md and docs/harnesses.md still said 12 extensions at HEAD. The
  manifest check now re-derives the count from `package.json`'s `pi.extensions`
  and fails on any wrong count it finds in README.md, AGENTS.md, or
  docs/harnesses.md, and a new assertion pins `extension-load.test.ts`'s
  hand-maintained `EXTENSIONS` array to the same manifest so the two copies
  cannot drift apart again.
- **The changelog checker's label list is synced with its named authority.**
  `changelog-structure.test.ts` cited `skills/update-changelog/SKILL.md` as the
  authority on block labels while knowing three labels the skill's list did not
  state (`Removed:`, `Changed:`) — doc and checker had drifted apart with
  nothing to catch it, and the checker's coverage of them depended on the live
  file's text. The skill now states the full canonical ordered set, a sync
  assertion fails if either side changes alone, and synthetic fixtures pin the
  order check (Added:/Removed:/Changed: passes; Removed: before Added: fails)
  independently of the live changelog.
- **Registered the parent's discovery tools in both settings files.** The
  orchestrator's parent bash guard and the delegation policy both directed the
  agent to use `grep`, `find`, and `ls` directly, but no config registered them:
  `defaultTools` held only `+tool_search` and `+codemode`, and pi's
  `tool_search` cannot surface built-in direct-exposure tools, so those
  directives were a dead end — the parent had no `grep`/`find`/`ls` to reach.
  Both `.pi/settings.json` and `.devcontainer/pi/settings.json` now declare
  `+grep`, `+find`, and `+ls` (with the example settings and docs synced), and
  a new sync test in `orchestrator-delegation.test.ts` pins every non-base
  entry of the delegation config's `discoveryTools` to a `+name` entry in both
  files, so the promise can't silently rot again.

Features:

- **Coder dispatches get a turn ceiling floor and a finalize-on-ceiling hatch.**
  The orchestrator now patches every `coder` subagent dispatch up to a
  `coderMaxTurnsFloor` (default `60`, only raised — an explicit higher
  `maxTurns` is kept) and appends a `finalizeHatch` suffix to the task brief
  (default: a stop-exploring-and-emit-your-final-report instruction; empty
  string disables, idempotent on re-entry) so a ceiling-bound worker wraps up
  with honest statuses instead of being killed mid-run. Both are new
  delegation-config knobs with merge branches, pinned by
  `orchestrator-delegation.test.ts`.
- **Reviewer runs are concurrency-capped and rate-limit failures auto-resume
  once.** `PI_SUBAGENT_REVIEWER_MAX_CONCURRENT` (default `2`) caps active
  `reviewer`/`security-reviewer` runs — over-cap reviewers stay `queued` and
  are admitted when a slot frees, without blocking non-reviewer dispatches.
  A reviewer attempt that settles `failed` with a provider rate-limit error
  (`429`/`rate limit`/`too many requests`) is auto-resumed exactly once with a
  fixed continue-and-finalize prompt; auto-resumes run sequentially through the
  same resume contract as `subagent_resume`, and a refused resume is dropped
  silently, never looped (an `autoResumeAttempted` flag, inherited by resume
  attempts, prevents repeats). Pinned by `lifecycle-failures.test.ts`.
- **Default subagent/delegation provider is now `opencode-go`.**
  `DEFAULT_PROVIDER` in the subagent extension and the built-in `explore`,
  `research`, and `coder` role specs route to `opencode-go` (`deepseek-v4.1-flash` for
  `explore`/`research`, `glm-5.3-flash` for `coder`) instead of `dbx`'s
  `model_service.models.1adp-*` ids; explicit `dbx` overrides keep working.

## v3.1.0 — 2026-12-03

Removed:

- **The `/explore` extension.** Dropped the interactive branch tree browser and
  quick-open transcript printer extension directory, its five test files, and
  every manifest, doc, and prose reference (`package.json`,
  `extension-load.test.ts`, `README.md`, `docs/harnesses.md`,
  `docs/harness/workflow-schema.md`, the harness-advancement tickets and
  research, and the bench trials protocol). The extension count drops from
  12 to 11.

## v3.0.0 — 2026-12-02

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

