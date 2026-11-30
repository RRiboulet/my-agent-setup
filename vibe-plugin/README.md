# my-agent-vibe

The in-repo Vibe plugin: the Pragmatic Orchestrator layer of this repository
([my-agent-setup](https://github.com/RRiboulet/my-agent-setup)) ported to Mistral
Vibe's declarative surfaces (skills, subagent profiles, hooks) instead of `pi`
TypeScript extensions — the `/delegation` skill, the role subagents, and the
delegation guardrail hooks. This directory is the source of truth; installing means
linking (or copying) it into `~/.vibe/plugins/`, and updating means `git pull`.

## Layout

```text
vibe-plugin/
├── plugin.json                     # Agent Plugins 1.0 manifest (my-agent-vibe 0.3.0)
├── skills/delegation/
│   └── SKILL.md                    # user-invocable /delegation: status | enforce | warn | off
├── ai.mistral.vibe/
│   ├── hooks.toml                  # the 9 delegation hooks (table below)
│   ├── scripts/
│   │   ├── parent-gate.mjs         # pre_tool parent guardrails + post_tool read tracker
│   │   ├── orchestrator-context.mjs # pre_agent: standing delegation instructions in enforce
│   │   ├── delegation-direct.mjs   # pre_agent: !direct prompt rewrite + one-shot marker
│   │   ├── delegation-loop-breaker.mjs # pre_tool: 4th identical call in a 40-call window denied
│   │   ├── delegation-reserve-lock.mjs # pre_tool: refuse writes on foreign-reserved paths
│   │   ├── delegation-commit-gate.mjs  # pre_tool commit/push gate + post_tool edit tracker
│   │   ├── delegation-settle-verify.mjs # post_agent: run verification.command at settle
│   │   └── lib/                    # config.mjs (schema), hookio.mjs, state.mjs,
│   │                               # shell.mjs (allowlist), editinfo.mjs
│   └── agents/
│       ├── coder.toml              # implementation worker (mistral-medium-latest)
│       ├── reviewer.toml           # read-only reviewer, verdict block (zai-glm-5-3)
│       ├── security-reviewer.toml  # read-only security audit (zai-glm-5-3)
│       └── explore.toml            # read-only explorer (deepseek-v4-1-flash-1017)
├── tests/                          # node --test suites: config + every hook + agent profiles + live smoke
└── docs/skill-porting-notes.md     # which of the 32 repo skills need prose edits
```

## Configuration: `.vibe/orchestrator.json`

Two files are read, later wins (project over user):

1. user: `~/.vibe/orchestrator.json`
2. project: `<project root>/.vibe/orchestrator.json` (requires a trusted folder)

The schema is shared with pi's `.pi/orchestrator.json`; the `reservations` and
`loopBreaker` blocks are Vibe-only additions:

```json
{
  "version": 1,
  "delegation": {
    "mode": "enforce | warn | off",
    "directPrefix": "!direct",
    "maxEditedFilesPerTurn": 2,
    "maxEditLines": 20,
    "steerUnlockThreshold": 2,
    "softFirstOffense": true,
    "discoveryReclassifyRefill": false
  },
  "block": { "waitForSubagents": false },
  "verification": { "command": "npm test", "timeoutMs": 300000, "maxOutputBytes": 16000 },
  "workspace": { "lockScope": "worktree | repo", "reserveOverride": false },
  "reservations": { "src/**": "holder-id" },
  "loopBreaker": { "repeatLimit": 3, "window": 40, "maxBlocksPerTurn": 1 }
}
```

| Key | Shared with pi | Meaning |
|---|---|---|
| `delegation.mode` | yes | `"enforce"` (default when unconfigured), `"warn"`, or `"off"`. Enforced by the hooks. |
| `delegation.directPrefix` | yes | Case-insensitive prompt prefix (`"!direct"`) that bypasses the parent guardrails for one turn. |
| `delegation.maxEditedFilesPerTurn` | yes | Parent `edit` cap per turn (default 2). |
| `delegation.maxEditLines` | yes | Parent `edit` cap on total changed lines across those files per turn (default 20). |
| `delegation.steerUnlockThreshold` | yes | `agents.*` steers in a turn that unlock parent editing (default 2). |
| `delegation.softFirstOffense` | yes | First violation of a given parent rule in a turn warns with the role-routing `system_message` instead of denying; the second same-rule violation in the turn hard-denies (default `true`; `false` restores the hard deny on the first offense). |
| `delegation.discoveryReclassifyRefill` | yes (pi-only behavior) | Refills the discovery budget once per turn on task reclassification. pi's default is `true` and pi enforces it; Vibe has no discovery budgets, so the key is accepted for schema parity and inert here at `false`. |
| `block.waitForSubagents` | yes (pi-only behavior) | Park a would-be settlement block while a delegated run is live. On pi the key lives at the **top level** of `.pi/orchestrator.json`, read by the gate config (`config.ts`) — the single effective path; pi's `delegation` section does not accept a `block` key (it warns and ignores it). pi's default is `true` and pi enforces it; Vibe has no subagent-run tracking, so the key is accepted for schema parity and inert here at `false`. |
| `verification.command` (+ `timeoutMs`, `maxOutputBytes`) | yes | Command run at each settle by `delegation-settle-verify`; its success marker gates commits. |
| `workspace.lockScope` | yes | `"worktree"` (default) or `"repo"` namespace for reserve-lock paths. |
| `workspace.reserveOverride` | yes (as config) | `true` lets a session write over a foreign reservation — pi's `override` action has no Vibe tool surface, so the escape hatch lives in config. |
| `reservations` | **Vibe-only** | Maps path globs to a holder id named when a foreign live session holds the claim. |
| `loopBreaker` | **Vibe-only** | `{ repeatLimit: 3, window: 40, maxBlocksPerTurn: 1 }` — pi's loop-breaker thresholds; `repeatLimit: 0` disables. |

All keys are optional; a malformed file or value never throws — the default is
used and a warning is recorded (same policy as pi's config reader). Object blocks
merge key by key across the two layers; the project layer wins.

**Parity with pi:** every behavior-shared key has an identical name and default
in both loaders — `mode: "enforce"`, `directPrefix: "!direct"`,
`maxEditedFilesPerTurn: 2`, `maxEditLines: 20`, `steerUnlockThreshold: 2`,
`softFirstOffense: true`. The two keys above marked pi-only behavior
(`discoveryReclassifyRefill`, `block.waitForSubagents`) are the one intentional
asymmetry: pi defaults them to `true` and enforces them, Vibe accepts them for
schema parity and leaves them inert at `false`. The reverse asymmetry is the
fail-open degradation notice below, which is Vibe-only.

## Hooks

All nine hooks are non-strict scripts and **fail open**: a hook error (missing
state, parse error, unreadable dir) allows the action instead of trapping the
session. A guardrail hook error (parent gate, loop breaker, reserve lock,
commit gate, settle verify) additionally records a **once-per-session
degradation notice** in `PLUGIN_DATA` and surfaces it as a `system_message`
naming the degraded guardrail — the action still proceeds. Scripts read the
event payload as JSON on stdin and answer with a structured-response JSON on
stdout. Wire protocol and registration:
[`ai.mistral.vibe/hooks.toml`](ai.mistral.vibe/hooks.toml).

| # | Hook | Type / match | Semantics |
|---|---|---|---|
| 1 | `delegation-parent-gate` | `pre_tool` on `write_file`/`edit`/shell/`process_start`/`agents.*` | The parent guardrails. In `enforce` (default): `write_file` denied; `edit` only on files read this session (tracked by hook 2), at most `maxEditedFilesPerTurn` files per turn and `maxEditLines` changed lines in total across them; shell tools limited to the read-only allowlist (`lib/shell.mjs`) plus `git add … && git commit …` bookkeeping; `process_start` denied. With `softFirstOffense` (default `true`), the first violation of a given parent rule in a turn warns via `system_message` with the role-routing message instead of denying; the second same-rule violation in the turn hard-denies. `steerUnlockThreshold` `agents.*` steers in a turn unlock editing for that turn; a `!direct` marker (hook 3) bypasses for that turn only. `warn` emits a `system_message` only; `off` passes. Subagents (`parent_session_id` set) are never gated. |
| 2 | `delegation-read-tracker` | `post_tool` on `read_file` | Records files read this session in `PLUGIN_DATA`, feeding hook 1's edit rule. |
| 3 | `delegation-direct` | `pre_agent` on main | Case-insensitive `!direct` (`delegation.directPrefix`) prefix on the prompt is stripped via a `prompt` rewrite and recorded as a one-shot marker (session+turn in `PLUGIN_DATA`) that hook 1 consumes once. Bypasses the parent guardrails only — never the reserve locks (6) or the commit gate (7). |
| 4 | `delegation-context` | `pre_agent` on main | In `enforce`, appends standing orchestrator instructions (`additional_context`) to each prompt so the model dispatches subagents instead of burning turns on tools hook 1 denies. Silent in `warn`/`off`, for subagents, and on a `!direct` turn. |
| 5 | `delegation-loop-breaker` | `pre_tool` on `*` | The (`repeatLimit`+1)-th identical tool call (same tool + canonical input) within the last `window` calls is denied, at most `maxBlocksPerTurn` denials per turn — pi's thresholds (3 within 40, 1 block/turn). Separate from the settle budget. |
| 6 | `delegation-reserve-lock` | `pre_tool` on `write_file`/`edit` | Refuses a write/edit on a path matching a `reservations` glob held by another **live** session, naming the holder. Claims are heartbeat files (`res-<hash>.json`, TTL 15 min default, `MAV_LOCK_TTL_MS` override) under `<git rev-parse --git-common-dir>/vibe-locks/`; sessions sharing a root (main + its subagents) never conflict. `workspace.reserveOverride: true` is the escape hatch. |
| 7 | `delegation-commit-gate` | `pre_tool` on shell tools | When `verification.command` is configured, `git commit` / `git push` / `gh pr create` / `gh pr merge` are denied unless a verify marker in `PLUGIN_DATA` (written by hook 9) is newer than the last recorded edit. Applies to every session. |
| 8 | `delegation-edit-tracker` | `post_tool` on `write_file`/`edit` | Records the last edit time in `PLUGIN_DATA`, feeding hook 7. |
| 9 | `delegation-settle-verify` | `post_agent` on main (timeout 300 s) | Runs `verification.command` in the project cwd at each settle; on success writes the timestamped verify marker, on failure denies with the output tail. Vibe's shared 3-denials-per-turn budget for `post_agent` is the `attemptCap` analog. |

## Role models (the ladder)

Each profile pins `active_model`; the parent/session default is seeded, never
forced (`.devcontainer/seed-vibe.sh` and the user's `config.toml` set
`zai-glm-5-3` only when absent):

| Role | Model |
|---|---|
| session/parent default | `zai-glm-5-3` |
| `coder` | `mistral-medium-latest` |
| `explore` | `deepseek-v4-1-flash-1017` |
| `reviewer`, `security-reviewer` | `zai-glm-5-3` |

Role→model routing on Vibe is done by these pinned profiles, not by patching spawns.
For per-role *thinking levels*, Vibe's alias mechanism is the upgrade path: define
the same model under a second `[[models]]` alias with its own level in
`~/.vibe/config.toml` and point the profile at it:

```toml
# ~/.vibe/config.toml — reviewer on the same model at high thinking
[[models]]
name = "zai-glm-5-3"
provider = "your-provider"
alias = "reviewer-strong"
thinking = "high"
```

```toml
# agents/reviewer.toml
active_model = "reviewer-strong"
```

## Usage

1. Install: link this directory into `~/.vibe/plugins/` (see below).
2. Activate: start a new session (or `/reload-plugins`), then check `/plugins`
   lists `my-agent-vibe` and `/skills` shows `delegation`.
3. Inspect or set the delegation mode with the user-invoked skill
   ([`skills/delegation/SKILL.md`](skills/delegation/SKILL.md)):

   ```text
   /delegation            # or /delegation status: effective mode (user + project
                          # layers, project wins), active reservations, loop breaker
   /delegation enforce    # write delegation.mode into the project
   /delegation warn       # .vibe/orchestrator.json (created if missing,
   /delegation off        # other keys preserved); hooks enforce from next turn
   ```

   Prefix a single prompt with `!direct` to bypass the parent guardrails for that
   turn only.
4. Delegate: spawn `my-agent-vibe:coder` for heavy edits and test runs,
   `my-agent-vibe:explore` for read-only discovery, `my-agent-vibe:reviewer` /
   `my-agent-vibe:security-reviewer` for independent reviews — each with a
   self-contained brief. The profiles are generally available too;
   `agents.list_configs` shows them (e.g. `my-agent-vibe:reviewer`).

## State locations

- `PLUGIN_DATA` (provided to plugin hooks, writable): `$PLUGIN_DATA/state/<session>.json`
  holds all session/turn-scoped state — files read this session, per-turn edit
  counts and steer counts, `!direct` one-shot markers, the loop-breaker window,
  edit timestamps and verify markers.
- Git common dir: `git rev-parse --git-common-dir` + `/vibe-locks/` holds the
  reserve-lock heartbeat files (`res-<hash>.json`), shared across worktrees of the
  same repo.

## Self-test

From the repo root:

```bash
node --test vibe-plugin/tests/*.test.mjs   # config + all 9 hooks + agent profiles + live smoke
```

The suites also run in this repo's CI (`node --test vibe-plugin/tests/*.test.mjs`
is a step in `.github/workflows/checks.yml`). A live smoke pipes real
pre_tool/pre_agent/post_agent payloads into each hook script in a fixture project
and asserts the deny/allow JSON (`tests/live-smoke.test.mjs`).

## Installing manually (fallback)

The scripted installer is the primary path: `bash scripts/install.sh --vibe` from the repo root links the skills, writes the routing snippet, links this plugin (junction on Windows, symlink elsewhere, `--copy` fallback), and checks the CLI; `--uninstall` removes exactly what it installed (see `docs/harness/vibe.md` §1). The manual equivalent, for where the installer cannot run:

```bash
# Linux / macOS
ln -s "$(pwd)/vibe-plugin" ~/.vibe/plugins/my-agent-vibe
```

```bat
:: Windows (junction; needs no symlink privilege)
cmd /c mklink /J "%USERPROFILE%\.vibe\plugins\my-agent-vibe" "%CD%\vibe-plugin"
```

Where a link is not possible, copy the directory and re-copy on update.

One asymmetry, deliberately: this plugin's own skill declares `user-invocable: true`, while the shared skills under the repo's `skills/` do not. Vibe resolves `/name` without the flag (proven in this spec's kickoff probes), and `scripts/validate.py` scopes its portable-frontmatter check to `skills/`; the plugin is a Vibe-native artifact and declares the key for explicitness.

## Deliberately left out (vs the pi orchestrator)

- The typed event bus, `advisor` second opinions, and workspace presence/peer
  messaging (`orchestrator_workspace`): in-process pi concepts with no hook
  surface. Vibe's `/sessions` page already shows open sessions per folder; reserve
  locks (hook 6) are the ported coordination piece.
- Reviewer-completion detection: hooks cannot observe async subagent completion,
  so the commit gate is verify-marker only; reviewers stay read-only and advisory.
- pi's settlement-gate parking (`/gate`, `orchestrator_override`, evidence
  re-arming) and the parent's discovery budgets: on Vibe the settle hook runs
  `verification.command` (hook 9) and Vibe's built-in 3-denials-per-turn budget is
  the `attemptCap` analog.
- `PI_CODING_AGENT_DIR` per-checkout isolation: unnecessary — Vibe has no code
  extensions to double-register.
