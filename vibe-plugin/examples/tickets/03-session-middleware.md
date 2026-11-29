---
status: ready
blocked-by: ["01"]
---

# 03: Session middleware authenticates requests

**Blocked by:** 01 (needs the users table)
**Status:** ready

## What to build

Requests carrying a valid session token are authenticated; requests without one pass through anonymously where the project allows it and are rejected on protected routes.

## Scope

Middleware and its tests. No endpoint changes (ticket 02), no end-to-end flow (ticket 04).

## Acceptance criteria

- [ ] A valid token attaches the user to the request
- [ ] An invalid or expired token is rejected on protected routes
- [ ] Tests cover valid, invalid, and missing tokens

## Validation

The middleware's test suite; covers all three criteria.
