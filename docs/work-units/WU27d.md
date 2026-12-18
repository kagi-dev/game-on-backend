# WU27d: one verify at a time on the local database and queue

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026 (block approved in chat: "write the rest of the units and continue")
Order: 27d (first of the block after WU30b; it keeps the automatic run from stopping on overlapping verify runs)

## Outcome

When several `npm run verify` runs start at once (the builder and the two reviewers), their database and queue steps run one after the other instead of side by side. A test no longer fails because another run's recovery sent its commands or another run's migration recreated a table.

## Scope

- `BE-19`: `scripts/with-db-lock.mjs`: connects with `DB_ADMIN_URL`, takes a PostgreSQL session advisory lock with a fixed key, runs the command it is given, and releases the lock when the command ends. A run that dies releases it with its connection. It prints when it waits and when it got the lock.
- `package.json`: `verify` runs `db:init`, `migrate:gameplay`, `migrate:access` and `test:integration` inside one `with-db-lock` call, after `env:up` and before `build` and `smoke`. Nothing else changes.

## Excluded

- The plugin's stop hook that runs `verify` in the reviewers: a point for evolve-build, not for this repository.

## Acceptance

1. `BE-19` Two `with-db-lock` calls started together, each running a command that writes its start and end time and sleeps 2 seconds, never overlap: the second starts after the first ends.
2. `BE-19` A `with-db-lock` call whose command fails passes that exit code on and releases the lock: a next call gets it at once.
3. `BE-19` Two `npm run verify` runs started together both end green (the output of both kept as evidence).

## Tests

- `BE-19 the database lock lets one verify run its database steps at a time` (new, integration)
- `BE-19 a failing command passes its exit code on and releases the lock` (new, integration)

## Dependencies

- WU25 (merged): `DB_ADMIN_URL` and the local database.

## Review size

Estimate, generous: code about 50 lines in 2 files (`scripts/with-db-lock.mjs` about 45, `package.json` about 2 changed); new tests about 90 lines in 1 file; 20 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- None.
