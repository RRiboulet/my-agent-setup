# Mistral Vibe harness: CLI setup, plugin, and unified devcontainers

> **Historical note (2026-11-29):** the ticket-wave machinery (`/orchestrate`,
> `orchestrator_wave`, `.vibe/wave.json`, wave gates) that this spec describes as
> current behavior has since been removed — see
> [2026-11-29-no-waves-pragmatic-orchestrator-only.md](2026-11-29-no-waves-pragmatic-orchestrator-only.md).
> The body below is kept unchanged as the record of its date; "found in proof"
> notes are historical.

## Objective

Make the agent setup work with Mistral Vibe the same way it works with `pi` today, minus pi-specific tooling: installable from this repo (`install.sh --vibe`), the full skill library plus wave orchestration and gates running under Vibe, and usable both host-side on the Oracle VPS (tmux) and inside the project devcontainers — with `pi` and the Vibe CLI installed the same, latest-tracking way across my-agent-setup, pupkeep, and analytics-agent.

## Current behavior

- `scripts/install.sh` supports `--user` (~/.agents/skills), `--claude`, `--project`/`--target`, `--instructions`, `--uninstall` — no Vibe mode. Vibe already reads `~/.agents/skills` and `~/.vibe/AGENTS.md`, so skills load on a Vibe machine, but agents, hooks, and the orchestrator have no install path.
- `docs/harnesses.md` has no Vibe section; `docs/harness/vibe.md` does not exist.
- `scripts/validate.py` `ALLOWED_KEYS = {name, description, disable-model-invocation, license}` — `user-invocable` is rejected as non-portable.
- Devcontainers diverge: this repo bakes `pi@1.6.1` (pinned for the `btw` mirror drift gate); pupkeep bakes `pi@1.7.0` and vendors the resolve/shared-state kit (`resolve-pi-agent-setup.sh`, `pi-agent-setup.version`/`.resolved`, `setup/link-shared-pi-state.sh`); analytics-agent has the same kit with a `PI_AGENT_VERSION` build variable. None install `uv` or Vibe; `VIBE_HOME` appears nowhere.
- VPS host (`oracle`): `pi` at `/usr/bin/pi` run in tmux against `agent-host`; `devc` opens containers and injects keys from `~/.config/devc/env`. No `uv`, no `vibe`, no `~/.vibe` anywhere on the VPS.
- A scratch Vibe plugin (orchestrate wave skill + frontier script, coder/reviewer/security-reviewer/explore profiles, commit + verification gates) exists at `~/.vibe/plugins/my-agent-vibe` on Windows — its scripts pass 18 standalone checks — but it is not in this repo.
- Skills: 16 of 32 are free of pi-isms; ~15 carry them (`/skill:` syntax, `.pi/`, opencode-go, codemode).

## Required behavior

- **R1 — Install**: `install.sh --vibe` works on Linux and Windows/Git Bash: checks/installs the CLI (`uv` + `mistral-vibe`), links skills into `~/.agents/skills`, writes/refreshes the routing snippet in `~/.vibe/AGENTS.md`, links the plugin into `~/.vibe/plugins/`; `--uninstall` removes exactly what it installed; `--copy` fallback where symlinks/junctions are unavailable.
- **R2 — Plugin**: the repo ships a Vibe plugin (Agent Plugins 1.0 manifest) providing: the `/orchestrate` wave skill with its frontier script; subagent profiles `coder`, `reviewer`, `security-reviewer`, `explore`; hooks for the commit gate (no `git commit` during an active wave without a `ready_to_commit` ticket) and the verification gate (`verifyCommand` runs at settle when all tickets are terminal; parks while children are outstanding or tickets are open; fail-open on error).
- **R3 — Versions**: every devcontainer (my-agent-setup, pupkeep, analytics-agent) tracks **latest for both CLIs**; resolution happens at build and is recorded in `.resolved` files (git tags for pi and the my-agent-setup release, PyPI for `mistral-vibe`).
- **R4 — Unification**: the canonical devcontainer kit lives in this repo; pupkeep and analytics-agent vendor it on their own `agent-kit-vibe` branches — `uv` + Vibe image layers, version files set to latest, `VIBE_HOME` volume, `MISTRAL_API_KEY` added to `containerEnv`, postCreate Vibe seeding.
- **R5 — Container state**: Vibe state in a container is private to the project (`VIBE_HOME` volume: config, sessions, trust, seeded by postCreate); credentials arrive only via `containerEnv` from the devc env file — never in images, repos, or committed files.
- **R6 — Host**: the VPS host runs Vibe the way pi runs today — tmux, `~/.vibe` config, installed through the same `install.sh --vibe` path.
- **R7 — Models**: the whole ladder runs on Mistral-hosted models for now: session/parent default `zai-glm-5-3`; `reviewer` and `security-reviewer` = `zai-glm-5-3`; `explore` = `deepseek-v4-1-flash-1017`; `coder` = `mistral-medium-latest`. The opencode-go provider hookup is deferred to a later change (see Non-goals).
- **R8 — Docs**: `docs/harness/vibe.md`, a Vibe section in `docs/harnesses.md`, `(vibe: /name)` annotations alongside the pi notes in skills, pi-only skills marked harness-specific, and a devcontainer recipe for projects not wired in this effort (lol-dataset).
- **R9 — pi unaffected**: existing pi flows keep working everywhere; Vibe wiring is added alongside the PI wiring, not replacing it. The only pi-facing changes are the version policy (R3) and kit adoption (R4).
- **R10 — Scratch plugin retired**: the scratch `~/.vibe/plugins/my-agent-vibe` is removed once the repo plugin is installed by `install.sh --vibe`.

## Non-goals

- A scripted `vibe -p` wave driver — waves stay in-session (skill + children + gates).
- lol-dataset wiring (recipe doc only).
- Auto-adding MCP servers — the Figma/Playwright `vibe mcp add` commands are documented, not executed by the installer.
- Porting pi extension TypeScript (orchestrator state machine, `btw`, `continue`, `answer`, `repo-explorer`, `mcp-catalogue`, `native-web-search`, `opencode-go-provider`).
- Wiring the opencode-go provider — the Mistral-hosted catalog covers the whole model ladder for now; opencode-go hooks in later as a `[[providers]]` entry, at which point `explore`/`coder` switch `active_model` with no other wiring.
- Changes to the production stack on the VPS, or to devc's UX beyond what containerEnv/volume additions require.
- A shared Vibe state volume; key material on any disk.

## Constraints

- Secrets flow only through the devc env file → `containerEnv` → process environment; never into images, version-controlled files, or build logs.
- Repo CI parity: `scripts/validate.py` green, `scripts/test.sh` green, new script tests in the `node --test` / sh-test house style; kit scripts tested the way `resolve-pi-agent-setup.test.sh` is.
- Latest-tracking must stay explainable: every resolution is recorded at build time; the `.resolved` files are the record.
- The plugin satisfies the Agent Plugins 1.0 schema, with the `ai.mistral.vibe` extension carrying hooks and agents.
- Windows: `install.sh --vibe` runs under Git Bash; the plugin link uses a junction or `--copy`; the Vibe Desktop app shares `~/.vibe` and inherits the setup.
- The ticket machine contract (`status` / `blocked-by` frontmatter) is unchanged — `/to-tickets` output stays compatible.

## Design decisions

- **Vendored kit, canonicalized in this repo.** Each project carries the same small, tested `.devcontainer/` scripts; this repo ships the canonical kit (templates + docs + tests) that projects vendor. Rejected: single-sourcing scripts from the my-agent-setup clone at build time (chicken-and-egg for the initializeCommand/Dockerfile-time scripts; looser offline determinism) and a shared base image (the projects' images legitimately diverge: postgres, ports, toolchains).
- **Plugin = Vibe's package format**, the analog of `pi install git:…`: one source of truth in the repo, installed by linking, updated by `git pull`. It supersedes the scratch plugin.
- **Auth via environment, not a shared-state volume.** pi needs `shared-agent-state` because pi stores auth as files; Vibe reads provider keys from the process environment, which devc already injects. Vibe state therefore stays fully private per project — one less moving part, and no key material on disk.
- **Gates as declarative, fail-open hooks.** The commit and verification gates cover the pi settlement gate's common paths; Vibe's built-in 3-denies-per-turn budget is the `attemptCap` analog. The full state machine (evidence re-arming, separate loopAttemptCap, advisor second opinions, file locks) is deliberately not ported.
- **The btw mirror moves with the resolution.** Under latest-tracking, when the pi resolution changes, the mirror is refreshed in the same change — the process the Dockerfile already documents for moving the pin. CI and the container consume the same recorded release, so they cannot drift apart silently.
- **Role models via agent profiles + config aliases**: `active_model` pins each role; per-role thinking levels use duplicate `[[models]]` aliases of the same underlying model.

## Test seams

1. **Kit scripts** — extend the `resolve-pi-agent-setup.test.sh` pattern (sh tests) to the Vibe resolution step and postCreate idempotency, vendored per project. Prior art: every project's `.devcontainer/` test files.
2. **Plugin** — `node --test` suites for `frontier.mjs` (frontier, cycle, dangling, done-releases) and both gates (park/deny/allow/fail-open matrices). Prior art: `tools/*.test.mjs`; the scratch plugin's 18 standalone checks become these tests.
3. **Installer** — `scripts/test.sh` gains `--vibe` / `--uninstall` roundtrip cases, run on Linux (container) and Windows (Git Bash).
4. **Highest seam** — `devc` rebuild of each devcontainer on `oracle` plus a Vibe smoke test inside it (`vibe --version`, frontier script on the bundled example tickets), one per project.
5. `scripts/validate.py` stays the frontmatter/manifest gate, extended only if the kickoff `user-invocable` test fails.

## Acceptance criteria

- [ ] R1: `install.sh --vibe` then `--uninstall` roundtrips clean on Linux and Windows/Git Bash; a fresh Vibe session lists the plugin and `/orchestrate` resolves.
- [ ] R2: plugin test suites pass in the repo's `node --test` run (frontier + both gate matrices).
- [ ] R3: after a rebuild, each project's `.resolved` files record both CLI resolutions; `pi --version` and `vibe --version` inside the container match the records.
- [ ] R4: all three devcontainers rebuild via `devc` with `uv` + Vibe present and `VIBE_HOME` volumes seeded; pi remains functional in each.
- [ ] R5: Vibe authenticates inside a container purely from `containerEnv`; no key material in the image or the seeded volume.
- [ ] R6: Vibe runs host-side on `oracle` in tmux with the full skill set.
- [ ] R7: the seeded config and profiles realize the Mistral-hosted ladder (`zai-glm-5-3` parent/reviewer/security-reviewer, `deepseek-v4-1-flash-1017` explore, `mistral-medium-latest` coder).
- [ ] R8: docs complete and linked (harnesses.md row, vibe.md, recipe); `validate.py` green with the skill annotations.
- [ ] R9: pi flows unaffected — existing pi tests stay green in all three repos.
- [ ] R10: the scratch plugin is gone; `~/.vibe` is managed by `install.sh --vibe` alone.

## Verification

- Repo: `python3 scripts/validate.py`; `bash scripts/test.sh`; the new `node --test` plugin/kit suites; the same kit tests inside pupkeep and analytics-agent on their branches.
- VPS: `devc` rebuild per project; `docker exec` checks (`vibe --version`, `pi --version`, seeded `VIBE_HOME` layout); smoke run of the frontier script and a two-ticket wave inside the container; host-side: a tmux session runs Vibe with the skills listed.
- Windows: `install.sh --vibe` under Git Bash; a fresh Desktop session shows the plugin (shared `~/.vibe`).

## Open assumptions

- ~~Vibe resolves `/name` for user-invoked skills without a `user-invocable` frontmatter flag~~ — **settled by direct evidence**: `/to-spec`, `/to-tickets`, and `/implement-spec` all resolved as slash commands in this session from repo skills loaded via `skill_paths`, none of which carry the flag. No `ALLOWED_KEYS` extension or frontmatter additions are needed; the validator stays untouched.
- ~~`mistral-vibe` publishes stable versions queryable via PyPI for the resolution step. Risk: low.~~ — **settled by kickoff probe (ticket 01, 2026-11-29)**: `curl https://pypi.org/pypi/mistral-vibe/json` returns the full package document; `info.version` is the latest release. Probe output: `name: mistral-vibe` / `version: 3.1.5`. The PyPI JSON API is the recorded query method for the resolution step.
- **Recorded by kickoff probe (ticket 01, 2026-11-29)** — pi CLI version resolution: `npm view @earendil-works/pi-coding-agent version` printed `1.7.0`, and the registry cross-check `curl "https://registry.npmjs.org/@earendil-works%2fpi-coding-agent"` (scoped name URL-encoded as `%2f`) read `dist-tags.latest: 1.7.0`. Both methods agree; `npm view` is the recorded query method for R3's pi half.
- The btw-mirror refresh keeps the drift gate meaningful under latest-tracking; churn on new pi releases is the accepted cost of the latest policy. Risk: medium; the gate will surface drift loudly rather than silently.
- ~~A junction (or `--copy`) reliably serves the plugin link on Windows. Risk: low.~~ — **settled by kickoff probe (ticket 01, 2026-11-29)**: verdict — a junction works as the plugin-link mechanism on this machine; the `--copy` fallback is not required. Under Git Bash, without elevation, `cmd //c mklink /J "<link>" "<target>"` printed `Junction created for C:\...\junction link <<===>> C:\...\target dir`; reading `<link>/probe.txt` through the junction returned the target's contents (`junction-probe-ok`); `rm` on the link removed the junction itself and left the target intact. The probe's link and target paths contained a space (mirroring this repo's `Default Project` checkout). Implementation note for `install.sh`: pass link and target as separate arguments (`cmd //c mklink //J "$LINK" "$TARGET"`); the single-string form with escaped quotes fails with `The filename, directory name, or volume label syntax is incorrect.`
- ~~The Mistral model catalog serves `zai-glm-5-3`, `zai-glm-5-3-flash`, and `deepseek-v4-1-flash-1017` to this account (all three appear in the current Vibe model list); confirmed by the kickoff smoke test. Risk: low.~~ — **settled as recorded evidence (ticket 01, 2026-11-29)**: all three Mistral-hosted aliases are present in the current Vibe model catalog for this account — this session's model routing surface enumerates `zai-glm-5-3` (GLM 5.3 (Mistral Hosted)), `zai-glm-5-3-flash` (GLM 5.3 Flash (Mistral Hosted)), and `deepseek-v4-1-flash-1017` (DeepSeek V4.1 Flash (Mistral Hosted)), alongside `mistral-large-4-0` and `mistral-medium-latest`. Final confirmation — auth and serving inside a container — rides with the first seeded container (ticket 07).
- Vibe's TUI is usable over ssh + tmux on the VPS (mouse-capture caveat documented in `docs/harness/vibe.md`). Risk: low.
- ~~**Found in the end-to-end proof (ticket 12)**: the coder profile's `zai-glm-5-3-flash` is denied at the current subscription tier (`model_unauthorized` / "requires a plan upgrade"). The wave degrades gracefully (generic children carry the coder instructions), and every other rung serves (`zai-glm-5-3` parent/reviewer, `deepseek-v4-1-flash-1017` explore). Owner decision: upgrade the plan to serve GLM 5.3 Flash, or re-pin the coder profile to a served model (e.g. `deepseek-v4-1-flash-1017`). Risk: none to wiring — this is a plan/pin decision only.~~ — **settled by owner decision (2026-11-29)**: re-pinned the coder rung to `mistral-medium-latest` (profile, ladder test, and ladder docs aligned in the same change); no plan upgrade. The wave no longer degrades on the coder rung.
