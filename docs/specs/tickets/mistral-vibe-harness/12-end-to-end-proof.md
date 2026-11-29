---
status: done
blocked-by: ["07", "08", "09", "10"]
---

# 12: The acceptance list walks green end to end

**Blocked by:** 07, 08, 09, 10
**Status:** done — all criteria walked with evidence; one follow-up decision recorded in the spec's Open assumptions (the coder rung's zai-glm-5-3-flash requires a subscription tier that serves it)

## What to build

The spec's acceptance criteria exercised as a whole: the three devcontainers rebuilt via `devc` with both agents working and versions matching the records, the host tmux session running, and one real two-ticket wave with the gates exercised — a commit attempt denied without a `ready_to_commit` ticket and then allowed, the verification gate parking on an open ticket and running `verifyCommand` at settle. pi regression green in all three repos. Every checkbox in the spec gets its evidence.

## Scope

Verification, and any small fixes the walk exposes. Not: new features.

## Acceptance criteria

- [ ] Every acceptance criterion in the spec is checked with real evidence
- [ ] Discrepancies the walk exposes are fixed or explicitly ticketed

## Validation

The walk itself, recorded; covers the spec's Verification section.
