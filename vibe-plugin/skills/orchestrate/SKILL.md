---
name: orchestrate
description: "User-invoked /orchestrate: run a ticket set as dependency-ordered waves — dispatch ready tickets to coder subagents, review each result, gate commits, record SHAs. Use when a tickets folder with blocked-by frontmatter needs verified, parallel execution."
user-invocable: true
disable-model-invocation: true
---

# Orchestrate waves

Execute a ticket set (from `/to-tickets`) as tiered waves: dispatch every ready ticket to a coder child, review its result, commit per ticket, then re-expand the frontier until done or blocked. You (the main session) are the orchestrator: you dispatch, route reviews, own git, and sync ticket status. You never implement tickets yourself.

## Commands

- `/orchestrate <ticketsDir>` — start a wave
- `/orchestrate status` — report wave state and the live frontier
- `/orchestrate abort` — cancel children and deactivate the wave

## State file: `.vibe/wave.json`

The gates read this file; keep it accurate at every step:

```json
{
  "active": true,
  "ticketsDir": "docs/tickets/<feature>",
  "verifyCommand": "npm test",
  "outstanding": 0,
  "startedAt": "2026-02-08T10:00:00Z"
}
```

- **Commit gate** (pre_tool): while `active` is true, `git commit` is denied unless some ticket has status `ready_to_commit`. It applies to you and to children.
- **Verification gate** (post_agent): parks while children are outstanding (`outstanding > 0`) or any ticket is still open. When a turn settles with every ticket terminal (`done`, `merged`, `blocked`), it runs `verifyCommand`; a failure denies settlement and injects the output tail as your next instruction.

## Start a wave

1. Resolve `<ticketsDir>` against the project root. Run the frontier script bundled with this skill (its directory is the skill base directory shown when this skill loads):
   `node "<skill-base-dir>/scripts/frontier.mjs" --dir <ticketsDir> --json`
   Exit 1 means cycles or dangling blockers: report the errors and stop — never "fix" ticket edges without asking.
2. No tickets found: suggest `/to-tickets` first and stop.
3. Pick `verifyCommand`: a `verify-command:` line in the spec or ticket folder, else the repository's quality gate, else ask the user. Confirm with the user before dispatching more than a handful of tickets.
4. Write `.vibe/wave.json` (schema above) with `outstanding: 0`.
5. Dispatch the first wave, then keep going frontier by frontier until `ready` and `active` are both empty.

## Dispatch a wave

For each ticket in `ready`, in id order:

1. Spawn a coder child through the agent tools (`agents.spawn`, reached via run_typescript; call `agents.list_configs` first for the exact profile names — plugin profiles are named like `my-agent-vibe:coder`). Give it a self-contained brief:
   - the ticket file path and its full body, plus the spec path if one exists;
   - implement the vertical slice end to end, keep the build green, run focused checks (load `tdd` for new behavior, `diagnosing-bugs` for fixes, `blast-radius` when crossing boundaries — when those skills are available);
   - do **not** commit, push, or touch other tickets — report files touched and check results;
   - if the ticket contradicts the code or the spec, stop and report instead of improvising.
2. Update `.vibe/wave.json`: increment `outstanding` for each spawn. Set the ticket frontmatter `status: implementing` and keep the `**Status:**` line in the body in sync.
3. **Never run two children on overlapping files.** If two ready tickets share file scope, dispatch one; queue the other for the next wave.

## Collect, review, commit

Call `wait` once for the wave, not per child. For each finished child:

1. Decrement `outstanding` in `.vibe/wave.json` first.
2. Failure or contradiction: retry once with `agents.send_message` (the child keeps its context). Second failure → set the ticket `status: blocked`, note why in the ticket, continue with the others.
3. Success → set `status: reviewing`, then spawn a reviewer child (`my-agent-vibe:reviewer`; `my-agent-vibe:security-reviewer` for auth, secrets, concurrency, or migration tickets). You run git — include the diff scope in the brief: the `git diff -- <files touched>` output, the ticket path, and its acceptance criteria. The reviewer is read-only.
4. Verdict:
   - `pass` / `accepted_with_notes` → set `status: ready_to_commit`.
   - `request_changes` → send the findings back to the coder child with `agents.send_message`, then re-review its report.
5. Commit per ticket: `git add <the ticket's files> && git commit` (the commit gate allows it: a `ready_to_commit` ticket exists). Then set `status: done`, add the verified SHA to the frontmatter (`commit: <sha>` from `git rev-parse --verify HEAD`), and sync the `**Status:**` line.
6. Re-run the frontier script. Newly unblocked tickets join the next wave. Repeat.

## Settle

- When all tickets are `done` (or `blocked` with reasons): the verification gate runs `verifyCommand` at your settle — run it yourself anyway, prove-it-works level. Failing → fix or mark blocked; do not end the wave on a red gate.
- Set `active: false` in `.vibe/wave.json` and leave the file as the wave record.
- Report: tickets with their SHAs, blocked tickets with reasons, check statuses. Never push or open a PR unless asked. If you stopped early, suggest `/handoff`.

## status / abort

- `status`: read `.vibe/wave.json`, run the frontier script, and report: active?, outstanding children, ready/active/blocked/done tickets, and the verifyCommand.
- `abort`: interrupt live children (`agents.list`, then `agents.interrupt`), set `active: false`, and report what remains and why.

## Parallel worktree mode

For large, file-independent tickets prefer `/implement-spec` semantics: one separate session per ticket in its own worktree (`start_session` with `placement: "new_worktree"`), merging each as it lands. The in-session children used here share one checkout: cheaper, but no file isolation.
