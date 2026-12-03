# Changelog

Versions are git tags. This repository is not published to npm.

Older releases are read from their tags with `git show vX.Y.Z:CHANGELOG.md` and are not kept in this file.

## Unreleased

Maintenance:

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

