# Skill porting notes: pi → Mistral Vibe

Scan of `skills/` in my-agent-setup @ `163b804` for pi-isms
(`tool_search`, `codemode`, `PI_ORCHESTRATOR*`, `PI_CODING_AGENT_DIR`, `PI_SUBAGENT*`,
`opencode-go`, `/skill:`, `.pi/`), plus frontmatter review. Hit counts per skill.
This is the working list for the skills-annotation pass (spec R8); the skill library
itself stays shared — Vibe loads it through `~/.agents/skills`.

## Clean as-is — 16 skills, zero hits

Load them via `skill_paths` and use them unchanged:

`architect`, `benchmark-checklist`, `blast-radius`, `commit`, `diagnosing-bugs`,
`grilling`, `idempotent-operations`, `in-your-own-words`, `interrogate`,
`prevent-recurrence`, `prove-it-works`, `retro`, `review-change`,
`show-me-your-work`, `tdd`, `writing-for-agents`

These are the core model-invoked engineering skills — the valuable bulk of the set.

## Light edits — ≤3 hits, mostly one syntax or path note

| Skill | Hits | Typical fix |
|---|---|---|
| `implement` | 1 | `/skill:` or `.pi/` mention → Vibe syntax |
| `implement-spec` | 1 | harness wording (sub-agent concurrency, worktree creation) → Vibe equivalents (`start_session` worktrees) |
| `to-spec` | 1 | `/skill:` mention |
| `to-tickets` | 1 | `/skill:` mention (the ticket contract itself is unchanged) |
| `github` | 1 | `.pi/` or `/skill:` mention |
| `update-changelog` | 1 | `/skill:` mention |
| `verify-app` | 2 | skill-name syntax |
| `devcontainer` | 2 | pi flags/paths |
| `handoff` | 3 | session-path / `.pi` references → Vibe session storage |
| `recall` | 3 | pi session log paths → `~/.vibe/logs/session/` |

## Harness-specific — port the concept, not the code

| Skill | Hits | Disposition |
|---|---|---|
| `add-model` | 16 | pi-only (opencode-go provider maintenance). Retire; Vibe models live in `[[models]]`/`[[providers]]` config. |
| `worktree` | 14 | Rewrite to Vibe's native worktrees (`--worktree`, `enter_worktree`, `start_session` with `placement: "new_worktree"`); drop `PI_CODING_AGENT_DIR` plumbing entirely. |
| `librarian` | 11 | Reference-cache mechanics; adapt or retire (Vibe has a built-in web search connector). |
| `native-web-search` | 7 | Retire — Vibe ships a `web_search` connector. |
| `teach` | 6 | Mostly path/config conventions; adapt references. |
| `tmux` | 4 | pi's private tmux socket mechanics; keep only if you use tmux from Vibe's bash. |
| `recall` / `handoff` | 3 | See above (light edits — listed here for their session-path hits). |

## Frontmatter: settled, no change needed

The 8 user-invoked skills (`handoff`, `implement`, `implement-spec`, `recall`, `teach`,
`to-spec`, `to-tickets`, `verify-app`) do not declare `user-invocable` in their
frontmatter, and direct evidence settled the open question: `/to-spec`, `/to-tickets`,
and `/implement-spec` all resolve as slash commands in a Vibe session from repo skills
loaded via `skill_paths`, none of which carry the flag. No `user-invocable` frontmatter
is added, and `scripts/validate.py`'s `ALLOWED_KEYS` stays untouched — repo CI stays
green with the skills exactly as they ship.

`disable-model-invocation: true` (which these skills use) is honored by Vibe:
they stay user-only, exactly the "only you start these" contract.

## Recommended order

1. Activate with `skill_paths` (done in config) and use the 16 clean skills as-is.
2. Fix the 10 light-edit skills in one pass (mostly single-line changes).
3. Retire `add-model` and `native-web-search`; rewrite `worktree` when first needed.
