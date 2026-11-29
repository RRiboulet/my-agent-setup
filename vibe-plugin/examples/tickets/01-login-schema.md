---
status: ready
blocked-by: []
---

# 01: Users table and migration for email login

**Blocked by:** None (can start immediately)
**Status:** ready

## What to build

A user row can be created with an email and a salted password hash, and the schema change is applied by the project's migration command.

## Scope

Schema and migration only: no API, no UI, no session handling (tickets 02 and 03).

## Acceptance criteria

- [ ] Migration creates a `users` table with a unique `email` and a non-null `password_hash`
- [ ] Migration is reversible (the down migration is clean)
- [ ] The repository's schema tests pass

## Validation

Run the migration suite; covers criteria 1 and 2.
