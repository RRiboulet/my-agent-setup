# Per-role default maxTurns ceilings (explore vs coder)

## Problem

The default `maxTurns` ceiling is one size fits all. For explore runs it is
roughly right, but coder runs doing multi-suite builds and sweeps routinely
exceed it mid-task, aborting at the ceiling with no report and forcing a
manual finalize steer for every heavy task.

## Evidence

From the 2026-12-05 implement-spec run (child transcripts under
`~/.pi/agent-host/tmux-subagents/01a246c3-8100-71a0-9e9e-fb908d4e622a/`):

- Explore runs aborted at 20-21 turns: `edbf293b`, `05acebf9` — the ~20-turn
  ceiling is about right for that role.
- Coder runs aborted at 30-46 turns, mid-build: `cf4308df`, `3fbf4ef3`,
  `5efb2b2d`, `a6e4f296`, `77450766`, `f75da1cc`, `06b8328d`, `65fe1747`,
  `67c98ccf` — multi-suite build tasks need 60+ turns.
- One coder near-miss survived at 44/45 turns (`575e5cd7`).

## Proposed fix

Per-role default ceilings: keep explore around ~20; raise the coder default to
60+ (or make the ceiling configurable per role so orchestrators can set it at
dispatch time).

## How to verify

Dispatch a coder with a multi-suite build at the new default and confirm it
completes with a full report instead of aborting at the ceiling; confirm
explore runs still terminate promptly.
