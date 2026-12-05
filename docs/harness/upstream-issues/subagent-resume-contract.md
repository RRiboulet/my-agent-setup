# One `subagent_resume` contract across surfaces (function tool vs codemode global)

## Problem

`subagent_resume` behaves differently depending on which surface it is called
from. The top-level function tool rejects calls in enforce mode with
"requires an explicit role… or prefix !direct", while the codemode
`tools.subagent_resume` global works fine for the same id. Guessing the wrong
surface costs a failed call and a re-read of the tool docs each time.

## Evidence

- 2026-12-05 implement-spec run: the same resume id succeeded via codemode
  `tools.subagent_resume` immediately after the top-level function tool
  rejected the call in enforce mode (child transcripts under
  `~/.pi/agent-host/tmux-subagents/01a246c3-8100-71a0-9e9e-fb908d4e622a/`).
- The same class of friction was recorded in the 2026-12-03 session, so this
  is not a one-off.

## Proposed fix

Unify the contract: the top-level function tool and the codemode
`tools.subagent_resume` global should accept the same arguments (role
validation either on both or on neither) for the same subagent id.

## How to verify

Call `subagent_resume` from both surfaces for the same id in an enforce-mode
session and confirm identical acceptance/rejection behavior and identical
argument requirements.
