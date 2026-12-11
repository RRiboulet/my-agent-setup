# Completion-gate inspection calls should bypass the parent's per-turn discovery budget

## Problem

The completion gate (`orchestrator_record_review`) demands parent-attributed
`git show`/`read` inspection of the diff, but the parent's per-turn
direct-discovery budget (4 reads) can already be exhausted by the time the
gate fires — and parent `bash` is delegation-gated. Recording the review then
requires user intervention (a fresh turn), even though the gate itself is
authorized work.

## Evidence

From the 2026-12-05 implement-spec run: the parent reached the
`orchestrator_record_review` gate with its per-turn direct-discovery budget
already spent; the required parent-attributed `git show`/`read` inspection
could not be performed, and recording the review required user intervention
(a fresh turn) (child transcripts under
`~/.pi/agent-host/tmux-subagents/01a246c3-8100-71a0-9e9e-fb908d4e622a/`).

## Proposed fix

Gate-authorized inspection calls: when `orchestrator_record_review` (or a
similar inspection gate) is armed, allow a small number of budget-exempt
`git show`/`read` calls attributed to the gate, so the policy check and the
evidence gathering it requires do not contradict each other.

## How to verify

Exhaust the parent's discovery budget, then complete a delegated edit and
record the review: the gate's required inspection should succeed without a
fresh turn or user intervention, and non-gate discovery calls should still be
budget-capped.
