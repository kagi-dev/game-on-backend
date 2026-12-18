# WU9b: Loose ends from the reviews

Spec version: PRD 0.3 (6 November 2026), architecture 0.4 (6 November 2026) · spec hash f18d79d1d646
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #11)
Order: 9b (after WU9)

## Outcome

The points the reviewers raised during WU2 to WU7 and the product owner accepted are closed: an empty visit is refused, the stub speaks the same contract on the token, a repeated rematch can never make a second session, the list refuses a bad `limit` or `cursor`, and the idempotency of observations is tested properly.

## Scope

- `BE-23`: a `visit` with zero darts is refused with 400 `invalidRequest` (contract 1.1.2: `minItems: 1` on `VisitSubmission.darts`; with WU9 in place the schema does it, this unit adds the test and the contract line).
- `BE-18`: stub mode requires a bearer token like the real backend: without one, 401 `unauthorized` on every stub route.
- `BE-10`: `rematch` records the answer under its `commandId` on the completed session before the new session is written, and checks the result of both writes; a repeated `commandId` after a failed second write answers the recorded result or a 500, never a second session.
- `BE-11`: `GET /sessions` with `limit` outside 1 to 100 or not an integer, or with a `cursor` that is not one the backend issued, answers 400 `invalidRequest` (contract 1.1.2 says so at the parameters).
- `BE-25`: the test on a repeated `observationId` sends a second batch with the same id and other darts and asserts the first is kept.
- `BE-19`: an unknown `GAMEON_MODE` makes the server refuse to start with an error naming the three modes, instead of falling back to `memory`; `scripts/smoke.mjs` checks only that verify itself leaves no `data/` (it records whether `data/` existed before it ran).
- `BE-06`: the input methods `GET /games` offers come from the contract's `InputMethod` enum in `src/http/contract-schemas.json`, not from a list in `src/app/catalogue.ts`.
- `BE-04`: `PATCH /me` sets `onboarded: true` only when `displayName` is non-empty after the merge; a valid patch without a name on a player without a name answers 200 with `onboarded: false`.

## Excluded

- The double engine run in `src/app/bot.ts` (correct, only a cost; revisit on measurements).
- Anything on hosting.

## Acceptance

1. `BE-23` Given a `visit` with `darts: []`, then 400 `invalidRequest` and the session unchanged.
2. `BE-18` Given stub mode and `POST /sessions` without a token, then 401 `unauthorized`; with a token, 201 as today.
3. `BE-10` Given a storage whose second write fails once, when `rematch` is called and then repeated with the same `commandId`, then at most one new session exists.
4. `BE-11` Given `GET /sessions?limit=0`, `?limit=101`, `?limit=abc` or `?cursor=nonsense`, then 400 `invalidRequest`.
5. `BE-25` Given a batch stored under an `observationId`, when a second batch with the same id and other darts is posted, then 202 and `listObservations` returns the first.
6. `BE-19` Given `GAMEON_MODE=files` (a typo), when the server starts, then it exits with an error naming `file`, `memory` and `stub`; given a `data/` directory that existed before the smoke test, then the smoke test passes.
7. `BE-06` Given the contract's `InputMethod` enum, then `GET /games` offers exactly those methods that the engine's catalogue also has, with no list of names in the backend's code.
8. `BE-04` Given a first-time player, when `PATCH /me` with `{ preferredBotLevel: 9 }` is sent, then `onboarded` is `false`; after `{ displayName: 'Bas' }` it is `true`.

## Tests

- `BE-23 an empty visit is refused` (new)
- `BE-18 the stub requires a token` (new)
- `BE-10 a repeated rematch never makes a second session` (new)
- `BE-11 a bad limit or cursor answers 400` (new)
- `BE-25 a repeated observationId keeps the first batch` (changed)
- `BE-19 an unknown mode refuses to start; a pre-existing data directory is not verify's` (new)
- `BE-06 the offered input methods come from the contract` (changed: the BE-06 catalogue test)
- `BE-04 onboarded needs a name` (new)

## Dependencies

- WU9 merged; contract 1.1.2 (`minItems: 1` on the visit's darts, `limit` and `cursor` rules) by the product owner before the build.

## Review size

Code 70 lines in 8 files (`src/app/catalogue.ts` 5, `src/stub/routes.ts` 8, `src/app/matches.ts` 20, `src/app/players.ts` 6, `src/server.ts` 6, `scripts/smoke.mjs` 8, `api-spec/openapi.yaml` lines not counted, `src/http/contract-schemas.json` regenerated); new tests 130 lines in 6 files; changes to existing tests 15 lines in 1 file. 25 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- None; every point was accepted by the product owner on 6 November 2026 during the reviews of WU2, WU4b and WU5.

Decision product owner, 6 November 2026: approved. Added from the WU7 review: `onboarded` becomes true only when `displayName` is non-empty after the merge (BE-04).

## Notes after the merge

- One review round, approved without mandatory fixes. Code 78 lines in 10 files (on the review limit), tests 112 lines in 8 files.
- PO decision 6 Nov: `BE-23 an empty visit is refused` is a regression guard (the WU9 schema already refuses it); red was shown with the schema check off.
- Contract: `GET /sessions` got the 400 response its parameter descriptions already named (1.1.3 unchanged in number).
- For WU10 or a small follow-up: `nextCursor` is plain base64 and can hold `+`, `/` and `=`, which a client that does not percent-encode turns into a space; use base64url. After a failed second write, a repeated rematch returns the recorded 201 with a session that was never written; the unit allowed "the recorded result or a 500", but a 500 (or re-doing the write) is the honest answer.
- `test/server.test.ts` tests `dataGuard` on its own, not `scripts/smoke.mjs` with an existing `data/`.
