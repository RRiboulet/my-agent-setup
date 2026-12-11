# On a maxTurns abort, grant the child one final report-emission turn (or persist a partial report from the transcript)

## Problem

When a subagent run hits its `maxTurns` ceiling, the abort path discards the
child's accumulated work without a final report-emission pass. The parent
receives a degraded ~69-byte empty report, and every recovery costs one manual
`subagent_resume` "finalize now" steer — reliable, but a wasted cycle and
tokens each time, and the pattern repeated on nearly every heavy task of a
single orchestrating session.

## Evidence

From the 2026-12-05 implement-spec run (child transcripts under
`~/.pi/agent-host/tmux-subagents/01a246c3-8100-71a0-9e9e-fb908d4e622a/`):

- Eleven runs aborted at ceiling, each leaving a ~69-byte empty report:
  - explore at 20-21 turns: `edbf293b`, `05acebf9`
  - coder at 30-46 turns: `cf4308df`, `3fbf4ef3`, `5efb2b2d`, `a6e4f296`,
    `77450766`, `f75da1cc`, `06b8328d`, `65fe1747`, `67c98ccf`
- One `subagent_resume` "finalize now" steer recovered each one — the
  transcript held everything needed; only the emission pass was missing.
- Near-miss: `575e5cd7` survived at 44/45 turns, showing how close the margin
  routinely is.

## Proposed fix

On a `maxTurns` abort, automatically grant the child one final
"emit your report now" turn, or persist a partial report synthesized from the
transcript so the parent never receives an empty ~69-byte shell.

## How to verify

Dispatch a coder with a genuinely long task at various ceilings and confirm a
full report lands without manual `subagent_resume` steering.
