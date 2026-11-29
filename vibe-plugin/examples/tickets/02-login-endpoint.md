---
status: ready
blocked-by: ["01"]
---

# 02: POST /login verifies credentials and issues a session

**Blocked by:** 01 (needs the users table)
**Status:** ready

## What to build

Posting valid email and password to `/login` returns a session token; invalid credentials return 401 without leaking which field was wrong.

## Scope

The endpoint and its tests. No middleware wiring (ticket 03), no end-to-end flow (ticket 04).

## Acceptance criteria

- [ ] Valid credentials return a session token with the project's standard response shape
- [ ] Invalid credentials return 401 with a generic message
- [ ] Tests cover both paths, including a non-existent email

## Validation

The endpoint's test suite; covers all three criteria.
