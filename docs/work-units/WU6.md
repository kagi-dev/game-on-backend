# WU6: Reads from the engine

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #7)
Order: 6 (after WU5)

## Outcome

The app reads everything it shows during and after a match from the engine, through the backend: the checkout route of the active competitor, the figures of the match, the complete log, and the session status that follows the clock. Nothing is computed in the backend.

## Scope

- `BE-12`: three read calls, each a thin use case in `src/app/reads.ts` that loads the session (404 when absent or another owner, as `get` does) and calls the engine's own function:
  - `GET /sessions/{id}/route` answers `{ route }` with the engine's `route(session)`: the beds for the active competitor, or `null` when there is no finish or the match is over.
  - `GET /sessions/{id}/statistics` answers the engine's `statistics(session, now)` with `now` from the `Clock` port.
  - `GET /sessions/{id}/log` answers the engine's `exportLog(session)` as is.
- `BE-14`: `src/app/status.ts` gives the session status as the engine's `status(session, now)` with the clock: `open`, `completed`, `discarded`, or `abandoned` when the engine says so (48 hours after the last entry). `SessionView.status` (`GET /sessions/{id}`), `SessionSummary.status` and the `status` filter of `GET /sessions` use it instead of `state.status`, so `status=abandoned` lists the abandoned sessions. The backend has no period of its own.
- `src/http/handlers/sessions.ts` gets the three GET routes; `Ports` is unchanged (the clock is already there).

## Excluded

- `GET /me/statistics` (BE-20, later).
- Response validation against the contract (WU9).
- Any figure, route or status computed by the backend.

## Acceptance

1. `BE-12` Given a board match where the active competitor has 40 remaining under double-out, when `GET /sessions/{id}/route` is called by the owner, then the status is 200 and `route` equals the engine's `route(session)` for that session (`['D20']`).
2. `BE-12` Given a completed match, when `GET /sessions/{id}/route` is called, then `route` is `null`.
3. `BE-12` Given a match with at least one committed visit, when `GET /sessions/{id}/statistics` is called, then the body deep-equals the engine's `statistics(session, NOW)` and has `competitors`, `legs` and `ranking`.
4. `BE-12` Given any session, when `GET /sessions/{id}/log` is called, then the body deep-equals the engine's `exportLog(session)` and `rebuildFromExport` of that body gives the same state.
5. `BE-12` Given another player's session, when any of the three is called, then the status is 404 `notFound`.
6. `BE-14` Given an open session whose last entry is 49 hours before the clock, when `GET /sessions/{id}` is called, then `status` is `abandoned` while `state.status` is still `open`; with the last entry 47 hours before, `status` is `open`.
7. `BE-14` Given one abandoned and one open session of the same player, when `GET /sessions?status=abandoned` is called, then only the abandoned one is listed, with `status: abandoned`.
8. `BE-12` [voorstel] Given an abandoned session, when `GET /sessions/{id}/statistics` is called, then the status is 200 and the body is `null`, the engine's answer (see Open decisions).

## Tests

- `BE-12 the route is the engine's route for the active competitor` (new)
- `BE-12 the route is null when the match is over` (new)
- `BE-12 the statistics are the engine's statistics` (new)
- `BE-12 the log is the engine's export and rebuilds the match` (new)
- `BE-12 another player's session answers 404 on route, statistics and log` (new)
- `BE-14 the status follows the engine's clock rule` (new)
- `BE-14 the list filters on the engine's status` (new)
- `BE-12 statistics of an abandoned session are null [voorstel]` (new)
- ~~`BE-11 the list filters on status` in `test/rematch-list.test.ts` (changed)~~ Corrected after the merge: that test name did not exist and the existing list test needed no change; acceptance 7 is covered by `BE-14 the list filters on the engine's status`.

## Dependencies

- WU5 merged (the list and its status filter).

## Review size

Code 75 lines in 4 files (`src/app/reads.ts` 35, `src/app/status.ts` 10, `src/app/matches.ts` 15 changed, `src/http/handlers/sessions.ts` 15); new tests 150 lines in 1 file (`test/reads.test.ts`); changes to existing tests 15 lines in 2 files (`test/api.ts` a clock that can be moved, `test/rematch-list.test.ts`). 30 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- The engine's `statistics` returns `null` for an abandoned or discarded session (A20). Decided by the product owner on 6 November 2026: the backend answers 200 with `null`, the engine's answer; contract 1.1.1 makes the statistics response nullable (`oneOf` Statistics, null, like the route). The alternative, 404, would hide a session that `GET /sessions/{id}` does return. The test keeps `[voorstel]` only because the decision was taken as a proposal in this unit; it is settled.

Decision product owner, 6 November 2026: approved, including the null statistics of an abandoned or discarded session; contract 1.1.1 carries the change.

## Notes after the merge

- Two review rounds (round 1 on the base-run evidence only, the plugin gap; round 2 approved). Code 57 lines in 4 files, tests 108 lines in 1 file; changes to existing tests 0.
- `load` is exported from `src/app/matches.ts` for `src/app/reads.ts`; keep `matches.ts` from becoming a helper module (move `load` to its own file when a third user appears).
- `docs/architecture.md` (modules table) still puts route, statistics and log in `matches.ts`; they live in `reads.ts`. For the next spec version.
