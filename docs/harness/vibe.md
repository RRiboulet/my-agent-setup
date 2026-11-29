# Mistral Vibe: Install, Delegation, and Containers

Mistral Vibe runs this repository's setup beside `pi`: the same 32 shared skills (linked into `~/.agents/skills`, routed by the snippet in `~/.vibe/AGENTS.md`) plus the Pragmatic Orchestrator ported to Vibe's declarative plugin surfaces — the user-invoked `/delegation` skill, four role subagent profiles with pinned models, and nine guardrail hooks — shipped in [`vibe-plugin/`](../../vibe-plugin/) and installed by [`scripts/install.sh --vibe`](../../scripts/install.sh). This page is the complete Vibe path: installation, `/delegation` and the delegation hooks, the model ladder, the ssh+tmux workflow, this repo's devcontainer, and the kit recipe for wiring another project. The `pi` flows are unchanged and remain the canonical matrix in [`harnesses.md`](../harnesses.md).

---

## 1. Installation: one command

```bash
bash scripts/install.sh --vibe
```

`--vibe` is a destination of its own that sets up everything except credentials:

- **Skills** — every skill in [`skills/`](../../skills/) linked into `~/.agents/skills/` (the shared, harness-agnostic location Vibe reads).
- **Routing snippet** — the managed block from [`instructions/AGENTS.md`](../../instructions/AGENTS.md) written or refreshed in `~/.vibe/AGENTS.md` (idempotent: re-running updates the block in place, never duplicating it).
- **Plugin** — [`vibe-plugin/`](../../vibe-plugin/) linked into `~/.vibe/plugins/my-agent-vibe`, so the checkout stays the single source of truth and updating means `git pull`. The link is a symlink on Linux/macOS and a **junction** on Windows (junctions need no elevation; link and target are passed as separate arguments to `cmd //c mklink //J`, which matters — the single-string form fails on paths with spaces). Where neither is possible, `--copy` installs a real directory (re-run to refresh it) marked with the same origin file the skills use.
- **CLI** — when `vibe` is not on PATH, installed with `uv tool install --python 3.14 mistral-vibe` (`--python 3.14` keeps uv off interpreter versions the CLI does not ship wheels for yet; uv fetches that Python itself). uv itself is installed first from its official script on Linux/macOS; on Windows the installer prints the PowerShell one-liner to run by hand instead. If the pinned Python is unavailable, the install retries with uv's default interpreter. A CLI that cannot be installed is a warning, not a failure — the skills, snippet, and plugin are still set up.
- **Unchanged** — `~/.vibe/config.toml` is never touched: model selection is yours (see §3). The Vibe Desktop app shares `~/.vibe` and inherits all of it.

`--uninstall` removes exactly what `--vibe` installed (skills, snippet block, plugin link or copy) and leaves foreign entries alone; the installed CLI stays (`uv tool uninstall mistral-vibe` removes it by hand). A foreign plugin directory is refused without `--force`, which backs it up first. A link this installer made through an earlier layout (`/agent-setup-vibe`, `/opt/agent-setup-vibe`, `/opt/pi-packages/my-agent-setup-*`) is migrated to the current checkout instead — but only when its recorded target has the managed plugin/skill shape (including the nested layout rooted at `/opt/agent-setup-vibe/my-agent-setup/` — that root only, the layout that actually nested the checkout); any other link — a look-alike name like `my-agent-setup-evil`, anything deeper than that one nested level, or the same `my-agent-setup` level under the other roots — keeps the refusal. The full roundtrip — install, re-run no-op, foreign-entry refusal, stale-link migration, uninstall leaving foreign entries — is pinned by the `--vibe` cases in [`scripts/test.sh`](../../scripts/test.sh).

Verify after installing: start a new session (or `/reload-plugins`), then `/plugins` lists `my-agent-vibe` and `/skills` shows `delegation`.

### MCP servers (documented, not installed)

The installer never adds MCP servers. Both catalogue entries are disabled by default on the `pi` side too; run these when wanted:

```bash
vibe mcp add figma --url https://mcp.figma.com/mcp --transport streamable-http
vibe mcp add playwright --transport stdio --command npx --arg=-y --arg=@playwright/mcp@latest --arg=--browser --arg=chromium --arg=--headless
```

Credentials for Vibe itself are environment-only: `MISTRAL_API_KEY` in the process environment (or `~/.vibe/.env` on a personal host — never committed, never in an image).

## 2. Usage: `/delegation`, role subagents, and the guardrail hooks

The plugin's role profiles are generally available, not tied to any runner: spawn `my-agent-vibe:reviewer` or `my-agent-vibe:security-reviewer` for an independent review, `my-agent-vibe:explore` for read-only discovery, and `my-agent-vibe:coder` for heavy edits and test runs — through the agent tools (`agents.spawn`; `agents.list_configs` first for exact profile names, plugin profiles are named like `my-agent-vibe:coder`), each with a self-contained brief. The parent session stays on the frontier model (§3) and keeps the conversation, planning, and tiny surgical edits.

### `/delegation` — mode control

The user-invoked `/delegation` skill (shipped in the plugin) is the Vibe counterpart of `pi`'s `/delegation` command:

```text
/delegation            # or /delegation status — prints the effective mode (user
                       # ~/.vibe/orchestrator.json + project .vibe/orchestrator.json,
                       # project wins), the layers read, active reservations, and
                       # the loop-breaker settings
/delegation enforce    # writes delegation.mode into the project .vibe/orchestrator.json
/delegation warn       # (created if missing, all other keys preserved)
/delegation off
```

The skill only reads and writes configuration — **the hooks enforce the mode** from the next turn. To bypass the parent guardrails for a single turn, prefix the prompt with `!direct` (case-insensitive, configurable via `delegation.directPrefix`); the `delegation-direct` hook strips it and lifts the parent guardrails once. `!direct` never bypasses the reserve locks or the commit gate.

### Config and hooks

The nine hooks in `ai.mistral.vibe/hooks.toml` read `.vibe/orchestrator.json` (project) over `~/.vibe/orchestrator.json` (user; project wins; `enforce` is the default when unconfigured) — the same schema as `pi`'s `.pi/orchestrator.json` plus the Vibe-only `reservations` and `loopBreaker` blocks. The full schema and hook table live in [`vibe-plugin/README.md`](../../vibe-plugin/README.md). In short:

- **Parent guardrails** — `parent-gate.mjs` (`pre_tool`): in `enforce`, the main session cannot `write_file`, may `edit` only files read this session within the per-turn caps (2 files, `maxEditedFilesPerTurn: 2`, and 20 changed lines in total across those files, `maxEditLines: 20`), and its shell is limited to a read-only allowlist plus `git add … && git commit …` bookkeeping; two `agents.*` steers in a turn unlock editing for that turn. With `softFirstOffense: true` (the default), the first violation of a given parent rule in a turn warns via `system_message` with the role-routing message instead of denying; the second same-rule violation in the turn hard-denies (`softFirstOffense: false` restores the hard deny on the first offense). `warn` only sends a `system_message`; `off` passes. Subagents are never gated. `orchestrator-context.mjs` (`pre_agent`) appends standing delegation instructions in `enforce` so the model dispatches subagents instead of retrying denied tools.
- **Loop breaker** — `delegation-loop-breaker.mjs` (`pre_tool`): the 4th identical tool call within a 40-call window is denied, at most once per turn.
- **Reserve locks** — `delegation-reserve-lock.mjs` (`pre_tool` on write/edit): a write to a path reserved by another live session is refused, holder named; heartbeats live under `<git rev-parse --git-common-dir>/vibe-locks/`; `workspace.reserveOverride: true` is the escape hatch.
- **Commit gate + settle verify** — `delegation-commit-gate.mjs` (`pre_tool` on commit/push/`gh pr`) requires a verify marker newer than the last edit when `verification.command` is configured; `delegation-settle-verify.mjs` (`post_agent`) runs that command at each settle and writes the marker on success.

All hooks **fail open** — missing state, parse errors, unreadable dirs mean allow — the same policy as the `pi` settlement gate they port. A guardrail hook error (parent gate, loop breaker, reserve lock, commit gate, settle verify) also records a once-per-session degradation notice in `PLUGIN_DATA` and surfaces it as a `system_message` naming the degraded guardrail; the gated action still proceeds. Cross-call state lives in `PLUGIN_DATA` (session/turn) or the git common dir (`vibe-locks/`). Vibe budgets `post_llm` + `post_agent` denials at **3 per turn**, the analog of the `pi` gate's `attemptCap: 3`.

Children's `bash` calls follow the session approval policy; for long autonomous runs cycle the approval policy (Shift+Tab → auto-approve).

## 3. The model ladder

The whole ladder runs on Mistral-hosted models for now; each profile pins `active_model`:

| Role | Model |
|---|---|
| session/parent default | `zai-glm-5-3` |
| `reviewer`, `security-reviewer` | `zai-glm-5-3` |
| `coder` | `mistral-medium-latest` |
| `explore` | `deepseek-v4-1-flash-1017` |

The parent default is seeded, never forced: the installer does not touch `~/.vibe/config.toml`, and the devcontainer's seeder writes `active_model = "zai-glm-5-3"` only when the key is absent (§5). Per-role *thinking levels* use duplicate `[[models]]` aliases of the same underlying model in `~/.vibe/config.toml` (the alias mechanism is the upgrade path; see [`vibe-plugin/README.md`](../../vibe-plugin/README.md) for the exact snippet). The opencode-go provider hookup is deferred: when it lands, `explore`/`coder` switch `active_model` to their `[[providers]]` entry with no other wiring.

## 4. ssh + tmux (host-side)

On the VPS (`oracle`), Vibe runs the way `pi` runs today: installed through the same `bash scripts/install.sh --vibe` from the `~/my-agent-setup` checkout, then started inside tmux — sessions persist, and `~/.vibe` holds the config and logs.

Two terminal notes:

- **Mouse capture** — Vibe's TUI enables mouse tracking, so while it holds the pane the terminal's own click-drag selection and scrollback do not receive events. Hold **Shift** while selecting (most terminals bypass the app's capture) or use tmux copy-mode (`prefix [`) for scrollback. This is the one ergonomic cost of running the TUI inside tmux over ssh; it does not affect the session itself.
- **True color** — tmux does not forward `COLORTERM`; this repo's `tmux.conf` already sets `setenv -g COLORTERM truecolor`, which is the variable Vibe reads (`PI_TRUE_COLOR` is `pi`'s, and does not apply).

## 5. The container story (this repo's devcontainer)

This repository's devcontainer runs Vibe beside `pi`, with the same private-volume discipline and one deliberate difference: **the Vibe volume never holds credentials**.

- **Recorded-resolution install** — [`.devcontainer/devcontainer.json`](../../.devcontainer/devcontainer.json)'s `initializeCommand` runs [`.devcontainer/resolve-agent-versions.sh`](../../.devcontainer/resolve-agent-versions.sh) on the host before the build; it reads `.devcontainer/mistral-vibe.version` (`latest` queries PyPI's package document, an exact pin stays offline) and writes `.devcontainer/mistral-vibe.resolved`. The [Dockerfile](../../.devcontainer/Dockerfile) copies the version + record pair (so a change on either side invalidates the cached layer), installs uv with its directories relocated into `/usr/local` and `/opt` (the build runs as root; the defaults would bury `vibe` under `/root`), runs `uv tool install --python 3.14 "mistral-vibe==$version"`, and asserts `vibe --version` matches the record.
- **Private state volume** — `VIBE_HOME=/home/vscode/.vibe` on the named volume `my-agent-setup-vibe-config` (explicit name; a compose-derived name would silently move on a repo rename). It carries config, sessions, and trust — nothing else.
- **Env-only auth** — Vibe reads provider keys from the process environment, so `MISTRAL_API_KEY` arrives through `containerEnv` from the host's devc env file and no auth file exists anywhere in the image, the volume, or the repo.
- **Seeding** — `postCreate.sh` repairs the volume's ownership (a first-run volume can arrive root-owned), then runs [`.devcontainer/seed-vibe.sh`](../../.devcontainer/seed-vibe.sh): `install.sh --vibe` from the mounted checkout, the parent default `active_model = "zai-glm-5-3"` in `config.toml` (only when absent), and trust for `/workspace` in `trusted_folders.toml`. Every step is idempotent — a rebuild never clobbers a choice made inside the container — and a failure is fatal: a container without the skill set and plugin is not partially ready. The seeder refuses to run against a `VIBE_HOME` that is not `$HOME/.vibe` rather than silently splitting state across two homes. Offline coverage: `sh .devcontainer/seed-vibe.test.sh`.

## 6. The kit: adopting it in another project

The kit is the small, tested `.devcontainer/` pattern above, vendored per project (the canonical copy lives here; `pupkeep` and `analytics-agent` vendor it on their own branches). **lol-dataset is the next candidate** — it has no Vibe wiring today and takes the recipe as-is. To adopt:

1. **Vendor the kit files**: `resolve-agent-versions.sh` + `resolve-agent-versions.test.sh`, `assert-agent-version-record.sh` + `assert-agent-version-record.test.sh`, `seed-vibe.sh` + `seed-vibe.test.sh`, and the three version files — `pi-cli.version`, `mistral-vibe.version`, `my-agent-setup.version` — each a single line, `latest` or an exact pin.
2. **Resolve at build**: `initializeCommand` runs the resolver; it records every resolution in `<subject>.resolved` next to its version file (gitignored — the record of *this* build). The three records land together or not at all: they stage in a temporary directory and move into place only after all three resolve — never committed. `pi` keeps its existing wiring; the kit adds alongside it, never replaces it.
3. **Image layers**: copy the helper plus each version + record pair, run `assert-agent-version-record.sh` per subject (an exact policy must equal its record — a "latest" policy may differ — and a missing or empty file fails loudly), install uv relocated, `uv tool install --python 3.14 "mistral-vibe==$version"`, assert `vibe --version` equals the record, and `mkdir` the `VIBE_HOME` directory so a first-run volume copies it.
4. **Volume and env**: a private named volume at `VIBE_HOME`, `MISTRAL_API_KEY` (and `GH_TOKEN`, project keys) through `containerEnv` from the devc env file — never an image, repo, or committed file.
5. **postCreate**: chown the volume before anything writes into it, run `assert-agent-version-record.sh` for every record the checkout carries, then seed idempotently from the project's agent-setup source.
6. **Tests**: the three offline sh suites run per project exactly as they do here (fake registries, fake HOME) — resolver, version-policy gate, seeding; add them to the project's checks.

One pin no longer differs from the `pi` side: the **agent-setup source the seeder runs** must be a checkout that contains `vibe-plugin/`, and since `v2.2.0` every stable tag does — the default newest-stable-`vX.Y.Z` resolution for `my-agent-setup.version` is therefore the right pin as-is. Only a pin held below `v2.2.0` still needs a vibe-carrying ref (for example the `vibe` branch or a snapshot of it) instead of a tag.

## 7. What is deliberately not ported

The plugin ports the deterministic core of the Pragmatic Orchestrator — parent guardrails, `!direct`, loop breaker, reserve locks, commit gate, settle verification, `/delegation` — via hooks and pinned profiles; see [`vibe-plugin/README.md`](../../vibe-plugin/README.md) ("Deliberately left out") for the exact list. Not ported, because Vibe's hook surface cannot express them: the typed event bus, the `advisor` second opinion, workspace presence/peer messaging (Vibe's `/sessions` page already shows open sessions per folder), reviewer-completion detection (the commit gate is verify-marker only, reviewers stay advisory), pi's settlement-gate parking (`/gate`), and the parent's discovery budgets. Vibe's built-in 3-denies-per-turn budget is the `attemptCap` analog. Concretely, the shared schema's pi-only-behavior keys `discoveryReclassifyRefill` and `block.waitForSubagents` are accepted here for parity but inert at `false` (pi defaults both to `true` and enforces them — pi reads `block.waitForSubagents` from the top-level `block` of `.pi/orchestrator.json`, owned by the gate config, never from the `delegation` section; every behavior-shared key — `mode`, `directPrefix`, `maxEditedFilesPerTurn: 2`, `maxEditLines: 20`, `steerUnlockThreshold: 2`, `softFirstOffense: true` — has the identical default on both loaders). The reverse asymmetry is the fail-open degradation notice described in §2: a failing guardrail hook surfaces one session-level `system_message` while the action still proceeds — that visibility is Vibe-only; pi's settlement gate fails open silently. Known harness-level limits are listed in [`harnesses.md`](../harnesses.md) §5.
