---
status: ready
blocked-by: ["02", "03"]
---

# 04: End-to-end login flow test

**Blocked by:** 02, 03 (endpoint and middleware must land first)
**Status:** ready

## What to build

One test drives the real application: create a user, log in, call a protected route with the issued token, and see it authenticated.

## Scope

A single end-to-end test and any test fixtures it needs. No product code changes; failures here mean tickets 02 or 03 are incomplete.

## Acceptance criteria

- [ ] The flow passes against the real app, not mocks
- [ ] The test fails if the token is dropped or the route is unprotected

## Validation

The end-to-end suite; covers both criteria.
