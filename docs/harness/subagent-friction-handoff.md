# Handoff: Subagent Friction Observed in the 2026-12-05 Implement-Spec Run (Retro Candidate)

Status: **partially fixed.** The kit-instruction layer (item 2 of the proposed
fixes below — the dispatch guidance) is implemented in `AGENTS.md`
("Subagent tools → Dispatch guidance"); the upstream harness items (1a-d) are
the remaining work, tracked as drafts in `docs/harness/upstream-issues/`.
Evidence paths are relative to
`~/.pi/agent-host/tmux-subagents/01a246c3-8100-71a0-9e9e-fb908d4e622a/` (this
run's child transcripts).

## Friction observed

1. **Turn-ceiling aborts emit no report.** Eleven subagent runs aborted at
   their `maxTurns` ceiling mid-task (explore at 20-21 turns; coder at 30-46),
   each leaving a degraded ~69-byte empty report. Every recovery cost one
   manual `subagent_resume` "finalize now" steer — reliable, but a wasted
   cycle and tokens each time, and the pattern repeated on nearly every heavy
   task of the run. Run ids: edbf293b, 05acebf9 (explore); cf4308df,
   3fbf4ef3, 5efb2b2d, a6e4f296, 77450766, f75da1cc, 06b8328d, 65fe1747,
   67c98ccf (coder). One near-miss survived at 44/45 turns (575e5cd7).
2. **Parallel frontier-model reviewers die on 429s.** Four concurrent
   reviewer-role runs all failed with provider `rate_limit_error`; sequential
   re-runs of the same transcripts succeeded untouched. Run ids: 9dd49d56,
   e8e562e5, 2270578c, 38ededf3.
3. **`subagent_resume` tool surface is guess-and-fail.** The top-level
   function tool rejects calls in enforce mode with "requires an explicit
   role… or prefix !direct" while the codemode `tools.subagent_resume` global
   works fine for the same id. The same class of friction was recorded in the
   2026-12-03 session.
4. **Parent-side inspection gates conflict with delegation policy.** The
   completion gate (`orchestrator_record_review`) demands parent-attributed
   `git show`/`read` inspection, while parent `bash` is delegation-gated and
   the per-turn direct-discovery budget (4 reads) was already exhausted —
   recording the review required user intervention (a fresh turn).

## Root-cause hypotheses (verify in the pi harness source)

- The maxTurns abort path discards the child's accumulated work without a
  final report-emission pass.
- Subagent concurrency defaults permit four simultaneous frontier-model
  calls, exceeding the provider's rate limit.
- The resume tool's enforce-mode role validation differs between the function
  tool and the codemode global.
- No reconciliation exists between orchestrator inspection gates and the
  parent's discovery-budget/delegation policy.

## Proposed durable fixes (highest layer first)

1. **pi harness upstream** (earendil-works/pi-coding-agent): (a) on a
   maxTurns abort, automatically grant the child one final
   "emit your report now" turn (or persist a partial report from the
   transcript); (b) per-role default ceilings (explore ~20 is fine; coder runs
   doing multi-suite builds need 60+); (c) one resume tool contract across
   surfaces; (d) throttle or serialize frontier-model reviewer dispatches.
2. **Kit instructions layer** (this repo): delegation guidance for future
   orchestrating sessions — heavy coder briefs should carry an explicit
   `maxTurns: 60+` AND a finalize-on-ceiling escape-hatch instruction;
   frontier-model reviews should run at most two concurrently.
3. **Upstream design note**: the completion-gate vs parent-budget conflict
   deserves a harness-level answer (e.g., gate-authorized inspection calls
   that bypass the discovery budget).

## Workaround already proven (copy it until the fix lands)

Every heavy coder brief in the 2026-12-05 run told the worker to finish within
~35 turns, and every ceiling abort was recovered with exactly one
`subagent_resume` finalize steer. Cheap, reliable, and it saved all eleven
aborted runs without lost work.

## How to verify a fix

Dispatch a coder with a genuinely long task at various ceilings and confirm a
full report lands without manual steering; dispatch four reviewers in parallel
and confirm no 429 aborts; call `subagent_resume` from both surfaces and
confirm identical contracts.
