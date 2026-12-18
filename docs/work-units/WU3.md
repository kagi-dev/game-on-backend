# WU3: Matches in memory

Spec version: PRD 0.1 (4 November 2026), architecture 0.2 (4 November 2026) · spec hash 82942fd29477
Status: approved by product owner on 4 November 2026
Order: 3

## Outcome

The real thing, in memory: a player creates a match, sends commands and gets the engine's answer back, with the bot playing its due visits inside the call. After this unit a complete 501 against the bot can be played through the API with the engine behind it; it is lost when the process stops.

## Scope

- `BE-07`: `POST /sessions` builds the `SessionHeaderInput` from the body with `sessionId` and `seed` from `Ids`, `createdAt` from `Clock`, `owner` = the player; creates it through the engine's session service; plays the bot when `nextBotRequest` is not null; answers 201 with the `SessionUpdate`. A body with `sessionId`, `seed`, `createdAt` or `rulesVersion` answers 400 `invalidRequest`. An engine rejection of the header answers 400 with the engine's code.
- `BE-08`: `POST /sessions/{id}/commands` loads the session, checks `expectedSeq === seq + 1` (409 `staleSequence`), applies through `service.apply` with `actor` = the player's member id and the clock, lets the service play the due bot visits, stores the new session with the version check, answers 200 with `{ session, entries, outcomes, voided }`. An engine rejection answers 400 with the engine's `code` and `message` and stores nothing.
- `BE-11` (single): `GET /sessions/{id}` answers the stored session as `Session`: `header`, `entries`, `state`, `voided`, `status` (from the engine's state: `open`, `completed`, `discarded`; abandonment is WU5), `seq`, `updatedAt`, `engineVersion`.
- `BE-13`: a session created by player A answers 404 `notFound` to player B on every call.
- `BE-17`: the memory storage writes with a version check on `seq`; the second of two writes with the same expected `seq` fails, and the call answers 409.
- `BE-08` (commandId): a command with a `commandId` already recorded on the session answers the recorded `SessionUpdate` of the first call with status 200 and applies nothing; the recorded results live in the stored session record (`commands: { [commandId]: SessionUpdate }`, bounded to the last 50).
- `BE-05`: `src/adapters/dev-identity.ts`: the bearer token (`Authorization: Bearer x`) maps to a player id that is a short hash of the token; no token answers 401 `unauthorized`. Player records themselves are WU6; here the player is `{ playerId, memberId: playerId }`.
- Ports in `src/ports/`: `Storage { getSession(id), putSession(session, expectedSeq), }`, `Identity { resolve(token) }`, `Clock { now() }`, `Ids { sessionId(), seed() }`. Adapters: `memory-storage.ts`, `dev-identity.ts`, `system-clock.ts`, `random-ids.ts` (crypto). The use cases in `src/app/matches.ts` take the ports as a parameter and are tested with a fixed clock and fixed ids.
- The bot: `createDartbotPort()` from `vendor/dartbot` behind the service, without history (history and retries are WU4).

## Excluded

- Bot history, bot retries, `POST .../bot`, `POST .../rematch`, `GET /sessions` list: WU4.
- Route, statistics, log, abandonment: WU5.
- `/me`, `/games`: WU6. File storage: WU7. Request validation against the contract: WU8 (the engine's own rejections give 400 in the meantime).

## Acceptance

1. `BE-07` Given a valid `SessionCreate` for self against dartbot level 9 with `autoscoring` and a fixed clock and ids, when `POST /sessions` is called, then the status is 201, `session.header.sessionId` and `seed` are the ids' values, `createdAt` is the clock's time, `owner` is the player, and `session.seq` equals the number of entries (0 when the human throws the bull-off first).
2. `BE-07` Given a `SessionCreate` for a dartbot that starts a manual match (`starter` = the bot), when `POST /sessions` is called, then the answer already contains the bot's first visit in `entries` and `session.seq` is 1.
3. `BE-07` Given a body that carries `sessionId`, when `POST /sessions` is called, then the status is 400 and `code` is `invalidRequest`.
4. `BE-07` Given a body the engine rejects (a `starter` under `autoscoring`), when `POST /sessions` is called, then the status is 400 and `code` is the engine's rejection code.
5. `BE-08` Given a manual-per-dart session at `seq` 0 with the human to throw, when `POST .../commands` is called with `expectedSeq` 1 and `{ type: 'dart', origin: 'manual', bed: 'T20' }`, then the status is 200, `entries` has that dart with `seq` 1, `session.state.currentVisit` has one dart and `session.seq` is 1.
6. `BE-08` Given a session against the dartbot where the human's visit is complete, when the third dart is sent, then the answer's `entries` contain the human's dart and the bot's `botVisit`, `outcomes` contain `visitCompleted` for both, and `session.seq` has grown by 2.
7. `BE-08` Given a session, when a command the engine rejects is sent (`{ type: 'undo' }` on a fresh session), then the status is 400, `code` is the engine's code, and `GET /sessions/{id}` shows `seq` unchanged.
8. `BE-17` Given a session at `seq` 1, when a command is sent with `expectedSeq` 1, then the status is 409 `staleSequence` and the session is unchanged; and when two commands with `expectedSeq` 2 are applied against the storage at the same time, then exactly one is stored.
9. `BE-11` Given a stored session, when `GET /sessions/{id}` is called by its owner, then the body has `header`, `entries`, `state`, `voided`, `status: 'open'`, `seq`, `updatedAt` and `engineVersion`.
10. `BE-13` Given a session of player A, when player B calls `GET`, or `POST .../commands`, then the status is 404 `notFound`.
11. `BE-05` Given no `Authorization` header, when any `/sessions` call is made, then the status is 401 `unauthorized`; given two different tokens, then they map to two different player ids; the same token maps to the same id.
12. `BE-08` Given a command with `commandId` `c1` was accepted at `expectedSeq` 2, when the same body is sent again, then the status is 200, the body equals the first answer, and the session is still at `seq` 2.
13. `BE-08` A full 501 against the dartbot (manual per dart, best of 1 leg) played through the API by the test with the engine's own route as the throw plan ends with outcome `matchCompleted` and `session.status: 'completed'`.

## Tests

- `BE-07 POST /sessions creates the session with server-chosen ids and clock` (new)
- `BE-07 POST /sessions plays the bot first when the bot starts` (new)
- `BE-07 POST /sessions rejects a body that sends sessionId` (new)
- `BE-07 POST /sessions passes the engine's rejection through as 400` (new)
- `BE-08 a manual dart is applied and returned as an entry` (new)
- `BE-08 the bot's visit follows the human's completed visit in one answer` (new)
- `BE-08 an engine rejection answers 400 and stores nothing` (new)
- `BE-17 a stale expectedSeq answers 409 and the session is unchanged` (new)
- `BE-17 two concurrent writes with the same expectedSeq store exactly one` (new)
- `BE-11 GET /sessions/{id} returns the session with status, seq and versions` (new)
- `BE-13 another player's session answers 404 on read and write` (new)
- `BE-05 missing token answers 401; tokens map to stable distinct player ids` (new)
- `BE-08 a repeated commandId answers the first result and applies nothing` (new)
- `BE-08 a full 501 against the dartbot completes through the API` (new)

## Dependencies

- WU1 merged. WU2 is independent (the stub does not share code with `src/app`); WU3 may be built before or after it.

## Review size

Code 200 lines in 9 files, of which commandId 20 lines (`src/ports/storage.ts`, `identity.ts`, `clock.ts`, `ids.ts`, `src/adapters/memory-storage.ts`, `dev-identity.ts`, `system-clock.ts`, `random-ids.ts`, `src/app/matches.ts`, `src/http/handlers/sessions.ts`, changes in `src/server.ts` and `router.ts`); new tests 280 lines in 3 files; changes to existing tests 0. 60 minutes of review. At the limit: if the handlers push code past 200 lines, split the handlers and `GET` into WU3b before building.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- The actor of a command: the player's `memberId` (equal to the player id in this unit) rather than a fixed `u1` as on the phone. Proposed: yes; the engine checks `notOwner` against the header's `owner`, and the owner is the player.
- `updatedAt`: the clock's time at the last write. Proposed: yes.
