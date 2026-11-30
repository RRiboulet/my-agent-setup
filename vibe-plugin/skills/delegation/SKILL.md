---
name: delegation
description: "User-invoked /delegation: inspect or set the Pragmatic Orchestrator delegation mode (enforce | warn | off | status) for Vibe sessions. Reads the user ~/.vibe/orchestrator.json and project .vibe/orchestrator.json layers (project wins) and reports the effective mode, active reservations, and loop-breaker settings; mode changes are written to the project file, preserving other keys. The guardrail hooks enforce the mode; a leading !direct bypasses the parent guardrails for a single turn."
user-invocable: true
---

# Delegation

Pragmatic Orchestrator delegation on Vibe: the main session stays the orchestrator
(conversation, planning, tiny surgical edits, fast read-only checks) and routes
broad search, heavy edits/tests, and reviews to the role subagents —
`my-agent-vibe:explore`, `my-agent-vibe:coder`, `my-agent-vibe:reviewer`,
`my-agent-vibe:security-reviewer` (spawn via `agents.spawn`, profiles listed by
`agents.list_configs`).

**This skill only reads and writes configuration. The mode is enforced by the
plugin's hooks** (`ai.mistral.vibe/hooks.toml`, scripts in
`ai.mistral.vibe/scripts/`) on every tool call and turn — enforcement applies from
the next turn after a mode change, not retroactively.

## Commands

- `/delegation` or `/delegation status` — print the effective configuration.
- `/delegation enforce` | `/delegation warn` | `/delegation off` — write
  `delegation.mode` into the project `.vibe/orchestrator.json`.

## Config layers (project wins)

Two files, merged in order — later wins:

1. user: `~/.vibe/orchestrator.json`
2. project: `<project root>/.vibe/orchestrator.json` (project-local config requires
   a trusted folder)

Both use the same schema as pi's `.pi/orchestrator.json`, plus the Vibe-only
`reservations` and `loopBreaker` blocks:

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

All keys are optional. Defaults when unconfigured (pi parity): `mode: "enforce"`,
`directPrefix: "!direct"`, `maxEditedFilesPerTurn: 2`, `maxEditLines: 20` (a
per-turn total across the edited files, not per edit), `steerUnlockThreshold: 2`,
`softFirstOffense: true`, `discoveryReclassifyRefill: false`,
`block.waitForSubagents: false`, `lockScope: "worktree"`, `reserveOverride: false`,
`loopBreaker: { repeatLimit: 3, window: 40, maxBlocksPerTurn: 1 }`, no
`verification.command`, no reservations. Object blocks merge key by key across
layers; a malformed file or value never throws — the default is used and the
reader records a warning.

## `/delegation` / `/delegation status`

1. Determine the project root (the session's cwd) and read both config files when
   they exist (`read_file`; a missing file is simply an unread layer, not an
   error).
2. Merge defaults → user layer → project layer (project wins, key by key inside
   object blocks).
3. Print a short report:
   - the effective `delegation.mode`, and which layer files were read (paths), so
     it is visible that the project layer wins over the user layer;
   - the other effective delegation settings (`directPrefix`,
     `maxEditedFilesPerTurn`, `maxEditLines`, `steerUnlockThreshold`,
     `softFirstOffense`, `discoveryReclassifyRefill`);
   - the active `reservations` (glob → holder id) — note that a claim is *live*
     only while its heartbeat file under
     `<git rev-parse --git-common-dir>/vibe-locks/` is within its TTL;
   - the `loopBreaker` settings (`repeatLimit` within `window`,
     `maxBlocksPerTurn`; `repeatLimit: 0` disables the breaker);
   - whether `verification.command` is configured (and the command).

## `/delegation enforce | warn | off`

Case-insensitive; anything else prints the usage line
`/delegation [status | enforce | warn | off]`.

1. Project config path: `<project root>/.vibe/orchestrator.json`.
2. If the file is missing, start from `{"version": 1}`. If it exists, read and
   parse it — if it is not valid JSON, stop and report the parse error; never
   overwrite a file you could not parse.
3. Set `delegation.mode` to the requested mode, creating the `delegation` object
   if needed. **Preserve every other key untouched.**
4. Write the file back with 2-space-indented JSON, then confirm with the new
   effective mode and remind: the hooks enforce the mode from the next turn, and a
   leading `!direct` in a prompt bypasses the parent guardrails for that turn
   only.

## `!direct` (single-turn bypass)

A case-insensitive `!direct` prefix (configurable via `delegation.directPrefix`) on
the user prompt is stripped by the `delegation-direct` `pre_agent` hook via a
prompt rewrite and recorded as a one-shot marker: the **parent guardrails only**
(write/edit caps, read-only shell allowlist) are bypassed for that single turn.
The reserve locks and the commit gate are separate hooks and are never bypassed.
Subagents are never gated in the first place.

## Enforcement map (what the hooks do with the mode)

| Hook | Type | Semantics |
|---|---|---|
| `delegation-parent-gate` | `pre_tool` on write/edit/shell/`agents.*` | `enforce`: `write_file` denied; `edit` only on files read this session, ≤ `maxEditLines` changed lines in total across up to `maxEditedFilesPerTurn` files per turn; shell limited to the read-only allowlist plus `git add … && git commit …` bookkeeping; `process_start` denied; `steerUnlockThreshold` `agents.*` steers unlock editing for the turn. `warn`: `system_message` only. `off`: pass. Subagents (`parent_session_id` set) never gated. |
| `delegation-read-tracker` | `post_tool` on `read_file` | Records files read this session (feeds the edit rule). |
| `delegation-direct` | `pre_agent` on main | Strips the `!direct` prefix, writes the one-shot bypass marker. |
| `delegation-context` | `pre_agent` on main | In `enforce`, appends standing orchestrator instructions so the model dispatches subagents instead of retrying denied tools. |
| `delegation-loop-breaker` | `pre_tool` on `*` | The (`repeatLimit`+1)-th identical call within the last `window` calls is denied, at most `maxBlocksPerTurn` per turn. |
| `delegation-reserve-lock` | `pre_tool` on write/edit | Refuses a write to a path reserved by another live session, naming the holder; `workspace.reserveOverride: true` is the escape hatch. |
| `delegation-commit-gate` | `pre_tool` on shell | `git commit` / `git push` / `gh pr create` / `gh pr merge` denied unless a verify marker newer than the last edit exists (only when `verification.command` is configured). |
| `delegation-edit-tracker` | `post_tool` on write/edit | Records the last edit time (feeds the commit gate). |
| `delegation-settle-verify` | `post_agent` on main | Runs `verification.command` at each settle; on success writes the verify marker, on failure denies with the output tail. |

All hooks **fail open**: a hook error (missing state, parse error, unreadable dir)
allows the action instead of trapping the session.
