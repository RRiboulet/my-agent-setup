# Mistral Vibe: Install, Waves, Gates, and Containers

Mistral Vibe runs this repository's setup beside `pi`: the same 32 shared skills (linked into `~/.agents/skills`, routed by the snippet in `~/.vibe/AGENTS.md`) plus the orchestrator layer ported to Vibe's declarative plugin surfaces — the `/orchestrate` wave skill, four role subagent profiles, and the commit/verification gates — shipped in [`vibe-plugin/`](../../vibe-plugin/) and installed by [`scripts/install.sh --vibe`](../../scripts/install.sh). This page is the complete Vibe path: installation, wave usage, the model ladder, the ssh+tmux workflow, this repo's devcontainer, and the kit recipe for wiring another project. The `pi` flows are unchanged and remain the canonical matrix in [`harnesses.md`](../harnesses.md).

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

`--uninstall` removes exactly what `--vibe` installed (skills, snippet block, plugin link or copy) and leaves foreign entries alone; the installed CLI stays (`uv tool uninstall mistral-vibe` removes it by hand). A foreign plugin directory is refused without `--force`, which backs it up first. The full roundtrip — install, re-run no-op, foreign-entry refusal, uninstall leaving foreign entries — is pinned by the `--vibe` cases in [`scripts/test.sh`](../../scripts/test.sh).

Verify after installing: start a new session (or `/reload-plugins`), then `/plugins` lists `my-agent-vibe` and `/skills` shows `orchestrate`. The frontier calculator also runs standalone:

```bash
node vibe-plugin/skills/orchestrate/scripts/frontier.mjs --dir vibe-plugin/examples/tickets
```

### MCP servers (documented, not installed)

The installer never adds MCP servers. Both catalogue entries are disabled by default on the `pi` side too; run these when wanted:

```bash
vibe mcp add figma --url https://mcp.figma.com/mcp --transport streamable-http
vibe mcp add playwright --transport stdio --command npx --arg=-y --arg=@playwright/mcp@latest --arg=--browser --arg=chromium --arg=--headless
```

Credentials for Vibe itself are environment-only: `MISTRAL_API_KEY` in the process environment (or `~/.vibe/.env` on a personal host — never committed, never in an image).

## 2. Usage: `/orchestrate` waves

Waves run **in-session**: the `/orchestrate` skill ([`vibe-plugin/skills/orchestrate/SKILL.md`](../../vibe-plugin/skills/orchestrate/SKILL.md)) drives the loop, children are agent sessions, and the two hooks gate it. There is no scripted `vibe -p` wave driver (a deliberate spec non-goal).

### Ticket contract

The same machine contract `/to-tickets` writes: one markdown file per ticket, YAML frontmatter `status` (missing means `ready`) and `blocked-by: ["01", ...]` (ids are filename stems), human-readable `**Status:**` lines kept in sync. The wave's status flow:

```text
ready → implementing → reviewing → ready_to_commit → done (commit: <sha>)
                                      ↘ request_changes → back to the coder
any step can end blocked (with a reason)
```

`done` (or `merged`) releases dependents; `ready_to_commit` does not.

### `.vibe/wave.json` and the two gates

The skill writes and keeps accurate a state file in the project root; the gates only read it:

```json
{ "active": true, "ticketsDir": "docs/tickets/<feature>", "verifyCommand": "npm test", "outstanding": 0, "startedAt": "2026-02-08T10:00:00Z" }
```

| Gate | Hook | Semantics |
|---|---|---|
| `wave-commit-gate` | `pre_tool` on `bash`/`git_bash`/`powershell`/`process_start` | While `active` is true, `git commit` is denied unless some ticket has status `ready_to_commit`. Matches the commit subcommand (`git -C path commit` included, `git log --grep=commit` not), and applies to the main session and to children. |
| `wave-verify-gate` | `post_agent` on the main session | The settlement gate. Parks while children are outstanding (`outstanding > 0`) or any ticket is open. When a turn settles with every ticket terminal (`done`, `merged`, `blocked`), it runs `verifyCommand`; a failure denies settlement and injects the output tail as retry feedback. |

Both gates **fail open** — missing state, parse errors, unreadable dirs mean allow — the same policy as the `pi` settlement gate they port. Vibe budgets `post_llm` + `post_agent` denials at **3 per turn**, the analog of the `pi` gate's `attemptCap: 3`.

### Running a wave

1. `/orchestrate <ticketsDir>` — the skill resolves the folder, runs the bundled frontier script (exit 1 means cycles or dangling blockers: report and stop), picks `verifyCommand` (a `verify-command:` line in the spec or folder, else the repo's quality gate, else asks you), and writes `.vibe/wave.json` with `outstanding: 0`.
2. **Dispatch** — each `ready` ticket goes to a coder child through the agent tools (`agents.spawn`, reached via `run_typescript`; `agents.list_configs` first for exact profile names — plugin profiles are named like `my-agent-vibe:coder`), with a self-contained brief. `outstanding` increments per spawn; two children never share file scope. `/orchestrate status` and `/orchestrate abort` report and cancel.
3. **Collect, review, commit** — `wait` once per wave. Each finished child decrements `outstanding`, then: failure → one retry via `agents.send_message`, second failure → `blocked` with the reason; success → `reviewing`, a reviewer child (security-reviewer for auth, secrets, concurrency, or migration tickets) judges the diff scope; `pass`/`accepted_with_notes` → `ready_to_commit`, `request_changes` → back to the coder. The parent owns git and commits per ticket (the commit gate allows it), then marks `done` with the verified SHA.
4. **Settle** — the verification gate runs `verifyCommand` at the settle boundary (run it yourself anyway, prove-it-works level); `active: false` turns the state file into the wave record. Blocked tickets are reported with reasons; nothing is pushed unless asked.

The role profiles are generally available, not wave-only: spawn `my-agent-vibe:reviewer` or `my-agent-vibe:security-reviewer` for any independent review, `my-agent-vibe:explore` for read-only discovery. Children's `bash` calls follow the session approval policy; for long autonomous waves cycle the approval policy or run scripted waves with `vibe -p "..." --worktree <name> --output json --auto-approve`. For large file-independent tickets, prefer `/implement-spec` semantics instead: one separate session per ticket in its own worktree.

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
- **Seeding** — `postCreate.sh` repairs the volume's ownership (a first-run volume can arrive root-owned), then runs [`.devcontainer/seed-vibe.sh`](../../.devcontainer/seed-vibe.sh): `install.sh --vibe` from the mounted checkout, the R7 parent default in `config.toml` (only when absent), and trust for `/workspace` in `trusted_folders.toml`. Every step is idempotent — a rebuild never clobbers a choice made inside the container — and a failure is fatal: a container without the skill set and plugin is not partially ready. The seeder refuses to run against a `VIBE_HOME` that is not `$HOME/.vibe` rather than silently splitting state across two homes. Offline coverage: `sh .devcontainer/seed-vibe.test.sh`.

## 6. The kit: adopting it in another project

The kit is the small, tested `.devcontainer/` pattern above, vendored per project (the canonical copy lives here; `pupkeep` and `analytics-agent` vendor it on their own branches). **lol-dataset is the next candidate** — it has no Vibe wiring today and takes the recipe as-is. To adopt:

1. **Vendor the kit files**: `resolve-agent-versions.sh` + `resolve-agent-versions.test.sh`, `seed-vibe.sh` + `seed-vibe.test.sh`, and the three version files — `pi-cli.version`, `mistral-vibe.version`, `my-agent-setup.version` — each a single line, `latest` or an exact pin.
2. **Resolve at build**: `initializeCommand` runs the resolver; it records every resolution in `<subject>.resolved` next to its version file (gitignored — the record of *this* build), all three committed together or not at all. `pi` keeps its existing wiring; the kit adds alongside it, never replaces it.
3. **Image layers**: copy each version + record pair, install uv relocated, `uv tool install --python 3.14 "mistral-vibe==$version"`, assert `vibe --version` equals the record, and `mkdir` the `VIBE_HOME` directory so a first-run volume copies it.
4. **Volume and env**: a private named volume at `VIBE_HOME`, `MISTRAL_API_KEY` (and `GH_TOKEN`, project keys) through `containerEnv` from the devc env file — never an image, repo, or committed file.
5. **postCreate**: chown the volume before anything writes into it, then seed idempotently from the project's agent-setup source.
6. **Tests**: the two offline sh suites run per project exactly as they do here (fake registries, fake HOME); add them to the project's checks.

One pin differs from the `pi` side while the Vibe work is unreleased: the **agent-setup source the seeder runs** must be a checkout that contains `vibe-plugin/` — and no release tag does yet. Until the Vibe work ships in a release, point that source at a vibe-carrying ref (for example the `vibe` branch or a snapshot of it); the `my-agent-setup.version` resolution is already the newest stable `vX.Y.Z` tag, so the upgrade when the release lands is the one-line pin change, with no other wiring.

## 7. What is deliberately not ported

The plugin ports the orchestrator's common paths, not its full state machine — see [`vibe-plugin/README.md`](../../vibe-plugin/README.md) ("Deliberately left out"): evidence re-arming, the separate loop budget and mid-run loop breaker, advisor second opinions, file locks, and the parent's hard delegation enforcement (edit caps, discovery budgets, steer-to-unlock). The two gates plus Vibe's built-in 3-denies-per-turn budget cover the common paths; grow the plugin when a real failure mode demands it. Known harness-level limits are listed in [`harnesses.md`](../harnesses.md) §5.
