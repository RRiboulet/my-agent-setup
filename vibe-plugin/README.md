# my-agent-vibe

The in-repo Vibe plugin: the orchestrator layer of this repository
([my-agent-setup](https://github.com/RRiboulet/my-agent-setup)) ported to Mistral Vibe's
declarative surfaces (skills, subagent profiles, hooks) instead of `pi` TypeScript
extensions — the `/orchestrate` wave dispatcher, the role subagents, and the
commit/verification gates. This directory is the source of truth; installing means
linking (or copying) it into `~/.vibe/plugins/`, and updating means `git pull`.

## Layout

```text
vibe-plugin/
├── plugin.json                     # Agent Plugins 1.0 manifest
├── skills/orchestrate/             # /orchestrate wave skill
│   ├── SKILL.md
│   └── scripts/frontier.mjs        # blocked-by DAG: ready frontier, cycle/dangling detection
├── ai.mistral.vibe/
│   ├── hooks.toml                  # the two gates
│   ├── scripts/
│   │   ├── commit-gate.mjs         # pre_tool: git commit requires a ready_to_commit ticket
│   │   └── verify-gate.mjs         # post_agent: run verifyCommand before settlement
│   └── agents/
│       ├── coder.toml              # implementation worker
│       ├── reviewer.toml           # read-only reviewer, verdict block
│       ├── security-reviewer.toml  # read-only security audit
│       └── explore.toml            # read-only explorer (cheap-tier slot)
├── examples/tickets/               # demo ticket set (login feature, 4 tickets, DAG)
├── tests/                          # node --test suites: frontier + both gates + agent profiles
└── docs/skill-porting-notes.md     # which of the 32 repo skills need prose edits
```

## Ticket contract

Same machine contract as `/to-tickets`: one markdown file per ticket, YAML frontmatter with `status` (missing = `ready`) and `blocked-by: ["01"]` (ids are filename stems). Status flow used by the wave:

```text
ready → implementing → reviewing → ready_to_commit → done (commit: <sha>)
                                      ↘ request_changes → back to coder
any step can end blocked (with a reason)
```

`done` (or `merged`) releases dependents; `ready_to_commit` does not.

## Gates

Both gates read `.vibe/wave.json` in the project root and **fail open** (missing state, parse errors, unreadable dirs → allow), like the pi gate they port.

| Gate | Hook | Semantics |
|---|---|---|
| `wave-commit-gate` | `pre_tool` on `bash`/`git_bash`/`powershell`/`process_start` | While a wave is active, `git commit` is denied unless some ticket has status `ready_to_commit`. Applies to the main session and to children. |
| `wave-verify-gate` | `post_agent` on the main session | The settlement gate. Parks while children are outstanding or any ticket is open. When a turn settles with every ticket terminal (`done`, `merged`, `blocked`), it runs `verifyCommand`; failure denies settlement and injects the output tail as retry feedback. |

State file schema (written and kept accurate by the wave skill):

```json
{ "active": true, "ticketsDir": "docs/tickets/<feature>", "verifyCommand": "npm test", "outstanding": 0, "startedAt": "2026-02-08T10:00:00Z" }
```

Vibe budgets `post_llm` + `post_agent` denials at **3 per turn** — the analog of the pi gate's `attemptCap: 3`.

## Role models (the R7 ladder)

The whole ladder runs on Mistral-hosted models for now; each profile pins `active_model`:

| Role | Model |
|---|---|
| session/parent default | `zai-glm-5-3` |
| `reviewer` | `zai-glm-5-3` |
| `security-reviewer` | `zai-glm-5-3` |
| `coder` | `mistral-medium-latest` |
| `explore` | `deepseek-v4-1-flash-1017` |

The opencode-go provider hookup is deferred (spec non-goal for now); when it lands,
`explore`/`coder` switch `active_model` to their `[[providers]]` entry with no other wiring.

For per-role *thinking levels*, Vibe's alias mechanism is the intended upgrade path:
define the same model under a second `[[models]]` alias with its own level in
`~/.vibe/config.toml`, and point the profile at it:

```toml
# reviewer on the same model at high thinking
[[models]]
name = "zai-glm-5-3"
provider = "your-provider"
alias = "reviewer-strong"
thinking = "high"
```

```toml
# reviewer.toml
active_model = "reviewer-strong"
```

## Usage

1. Install: link this directory into `~/.vibe/plugins/` (see below).
2. Activate: start a new session (or `/reload-plugins`), then check `/plugins` lists `my-agent-vibe` and `/skills` shows `orchestrate`.
3. Try the frontier calculator standalone, from the repo root:
   `node vibe-plugin/skills/orchestrate/scripts/frontier.mjs --dir vibe-plugin/examples/tickets`
4. Run a real wave: `/to-tickets` (from the shared skill library) to create tickets, then `/orchestrate <ticketsDir>`.
   Invocation note: type `/orchestrate` and select the skill completion before adding prose — text appended after the command (`/orchestrate docs/tickets run now`) is sent as plain text unless the completion is selected. The model recovers by reading the skill itself, but the completion is the clean path.

Role profiles are generally available too — `agents.list_configs` shows them (e.g. `my-agent-vibe:reviewer`); spawn one for any independent review, not just waves.

## Approvals during waves

Children's `bash` calls follow the session approval policy: under `accept-edits` you are asked for commands outside your `[tools.bash]` allowlist. For long autonomous waves, cycle the approval policy (Shift+Tab → auto-approve) or run scripted waves from the shell with `vibe -p "..." --worktree <name> --output json --auto-approve`.

## Optional: MCP servers (ports of `mcp/catalogue.json`)

Both are disabled by default in the pi catalogue; add them when wanted:

```bash
vibe mcp add figma --url https://mcp.figma.com/mcp --transport streamable-http
vibe mcp add playwright --transport stdio --command npx --arg=-y --arg=@playwright/mcp@latest --arg=--browser --arg=chromium --arg=--headless
```

## Self-test

From the repo root:

```bash
node vibe-plugin/skills/orchestrate/scripts/frontier.mjs --dir vibe-plugin/examples/tickets   # exit 0, ready: 01-login-schema
printf '%s' '{"tool_input":{"command":"git commit -m x"}}' | node vibe-plugin/ai.mistral.vibe/scripts/commit-gate.mjs   # no wave state: silent allow
node --test vibe-plugin/tests/*.test.mjs                                                     # the full suites: frontier + both gates + agent profiles
```

(With a `.vibe/wave.json` present and no `ready_to_commit` ticket, the same commit-gate payload prints a deny decision JSON.)

The suites also run in this repo's CI (`node --test vibe-plugin/tests/*.test.mjs` is a step in `.github/workflows/checks.yml`).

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

- The full settlement state machine: evidence re-arming, separate `loopAttemptCap`, mid-run loop breaker, advisor second opinions, `workspace.lockScope` file locks. The two gates plus the built-in 3-deny/turn budget cover the common paths; grow it when a real failure mode demands it.
- Parent hard delegation enforcement (per-turn edit caps, discovery budgets, steer-to-unlock): Vibe's parent leans on instructions plus your bash allowlist.
- `PI_CODING_AGENT_DIR` per-checkout isolation: unnecessary — Vibe has no code extensions to double-register.
