# WU4b: Observations

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #4)
Order: 4b (after WU4)

## Outcome

The autoscoring side of a visit has its own call. The app sends what the model saw, the backend stores it next to the match, and nothing in the game changes. The camera figures and the training labels have a source that does not run through the engine.

## Scope

- `BE-25`: `POST /sessions/{id}/observations` takes an `ObservationBatch` (contract 1.1.0), checks that the session belongs to the player (404 otherwise) and that the batch has an `observationId` of 8 to 64 characters, a `visit` reference and `darts` (400 `invalidRequest` otherwise), stores it under `(sessionId, observationId)` through the `Storage` port and answers 202 with an empty body. The same `observationId` again answers 202 and stores nothing new.
- `src/app/observations.ts`: the use case; it reads the session only to check the owner and never writes it. `Storage` gets `putObservation(sessionId, batch)` and `listObservations(sessionId)`; the memory adapter implements both.
- The session's `seq`, entries and state are untouched by an observation; the engine is not called.

## Excluded

- The join of observations with the engine's committed darts into camera figures (GO-AUT-007) and labels: a reporting unit after release 1's core (with BE-20).
- Validation of the full `ObservationBatch` shape against the contract: WU9.

## Acceptance

1. `BE-25` Given a camera session with one committed visit, when an `ObservationBatch` for that visit with three darts is posted by the owner, then the status is 202, the body is empty, and `listObservations` returns the batch under its `observationId`.
2. `BE-25` Given the same batch posted twice, then both answer 202 and `listObservations` returns it once.
3. `BE-25` Given a batch without `observationId`, or with no `darts`, then the status is 400 `invalidRequest` and nothing is stored.
4. `BE-25` Given another player's session, then the status is 404 `notFound`.
5. `BE-25` Given any accepted batch, then `GET /sessions/{id}` afterwards shows the same `seq`, entries and state as before.

## Tests

- `BE-25 an observation batch is stored next to the match and answers 202` (new)
- `BE-25 a repeated observationId is stored once` (new)
- `BE-25 a batch without observationId or darts answers 400 invalidRequest` (new)
- `BE-25 another player's session answers 404` (new)
- `BE-25 an observation never changes the session` (new)

## Dependencies

- WU4 merged (the visit protocol the batch refers to).

## Review size

Code 80 lines in 4 files (`src/app/observations.ts` 35, `src/ports/storage.ts` 8, `src/adapters/memory-storage.ts` 15, `src/http/handlers/observations.ts` 22); new tests 110 lines in 1 file; changes to existing tests 10 lines in 1 file (`test/api.ts`). 25 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- None.

## Notes after the merge

- One review round, approved without mandatory fixes. Code 71 lines in 6 files, tests 75 lines in 3 files.
- For WU9: the test on a repeated `observationId` sends the same batch twice; a second post with the same id and other darts would guard "stores nothing new" properly. An empty `darts` array is accepted (the contract has no `minItems`).
- `playerOf` is now shared between the sessions and observations handlers; `test/order.test.ts` changed for the Storage double (typecheck), not listed in the unit.
- Plugin: `rood --tegen base` does not copy changed test helpers (`test/api.ts`) to the base, so the tool showed no red; the manual base run did. For evolve-build 0.2.2, with the submodule gap of WU4.
