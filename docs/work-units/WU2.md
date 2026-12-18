# WU2: Stub for the app team

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 4 November 2026; re-approved on 6 November 2026 for specs 0.2/0.3 · merged 6 November 2026 (PR #6)
Order: 2 (built after WU4)

## Outcome

With `GAMEON_MODE=stub` the server plays back matches recorded from the real engine and dartbot: the app team creates a session, sends commands with the next `expectedSeq` and gets the real `SessionUpdate` shapes back, without the engine running behind the API. The recordings are made by a script in the repo, so they can be remade when the engine or the contract changes.

## Scope

- `BE-18`: `scripts/record-fixtures.ts` plays three matches through the engine's session service with the dartbot behind `BotPort` and fixed seeds, and writes `fixtures/stub/<name>.json`, each a `{ create: SessionCreate, steps: SessionUpdate[] }` where `steps[0]` is the answer to `POST /sessions` and `steps[n]` the answer to the n-th accepted command, in the protocol of contract 1.1.0: one `visit` per turn (three darts from the camera or the board, with detection figures for camera darts), `bullOffDart` for the bull-off, `undo` once in each recording. The three matches: `bot-camera` (self against dartbot level 9, autoscoring camera, bull-off, best of 3 legs), `guest-board` (self and guest, darts tapped on the board, p1 starts, best of 3 legs), `solo-board` (one competitor, darts tapped on the board, one leg). Every match is played to `matchCompleted`.
- `BE-18`: `src/stub/stub-matches.ts` serves `POST /sessions` (201, the first recording whose `create.inputMethod` and number of competitors match the body [voorstel]; 400 `invalidRequest` when none matches), `GET /sessions/{id}` (the current recorded session), `POST /sessions/{id}/commands` (the next step when `expectedSeq` is the next sequence number, 409 `staleSequence` otherwise, 400 `sessionCompleted` after the last step) and `POST /sessions/{id}/bot` (same as a command: the next step). Stub sessions live in memory per process; each `POST /sessions` gets a fresh id.
- `src/server.ts` wires the stub routes when `GAMEON_MODE=stub`; the smoke test also starts the stub once and plays the first two steps of `bot-camera`.

## Excluded

- Any real engine call behind the API: WU3.
- `GET /sessions`, route, statistics, log, `/me`, `/games` in stub mode: not in release 1 of the stub; the app team gets those with WU4 to WU6 against the real backend.
- Request validation against the contract: WU8.

## Acceptance

1. `BE-18` Given `npm run record-fixtures` has run, then `fixtures/stub/` holds three files, each with a `create` body that validates as `SessionCreate` and a `steps` array whose last element has an outcome `matchCompleted`.
2. `BE-18` Given the stub, when `POST /sessions` is called with a body for self against a dartbot with `autoscoring`, then the status is 201 and the body equals `steps[0]` of `bot-camera` except for `sessionId`, which is fresh and the same in `session.header.sessionId` and in every later answer.
3. `BE-18` Given a stub session at `seq` n, when `POST .../commands` is called with `expectedSeq` n+1 and any command, then the status is 200 and the body equals `steps[k]` for the next k, with the fresh `sessionId`.
4. `BE-18` Given a stub session at `seq` n, when `POST .../commands` is called with `expectedSeq` n, then the status is 409 and `code` is `staleSequence`, and `GET /sessions/{id}` still answers the state at n.
5. `BE-18` Given a stub session after its last step, when a command is sent with the next `expectedSeq`, then the status is 400 and `code` is `sessionCompleted`.
6. `BE-18` Given the stub, when `POST /sessions` is called with a body that matches no recording (three competitors), then the status is 400 and `code` is `invalidRequest`.
7. `BE-18` Given the stub, when `GET /sessions/unknown` is called, then the status is 404 `notFound`.
8. `BE-01` `npm run verify` passes, with the smoke test playing two steps in stub mode.

## Tests

- `BE-18 record-fixtures writes three recordings that end in matchCompleted` (new)
- `BE-18 stub POST /sessions answers the bot-camera recording with a fresh sessionId [voorstel]` (new)
- `BE-18 stub plays the next recorded step on the next expectedSeq` (new)
- `BE-18 stub answers 409 staleSequence on a wrong expectedSeq and keeps the state` (new)
- `BE-18 stub answers 400 sessionCompleted after the last step` (new)
- `BE-18 stub answers 400 invalidRequest when no recording matches [voorstel]` (new)
- `BE-18 stub answers 404 notFound for an unknown session` (new)

## Dependencies

- WU1 merged: router, errors, server, smoke. WU4 merged: the recording script uses the visit translation of WU4 to produce real answers.

## Review size

Code 190 lines in 4 files (`scripts/record-fixtures.ts`, `src/stub/stub-matches.ts`, `src/stub/routes.ts`, changes in `src/server.ts` and `scripts/smoke.mjs`); new tests 180 lines in 2 files; changes to existing tests 10 lines in 1 file (smoke). 50 minutes of review. The fixtures are data, not code, and do not count.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- Matching a `SessionCreate` to a recording by input method and number of competitors only, ignoring config and bot level. Proposed: yes, the stub is for screens; a mismatch in settings does not matter to the app team this week.
- Playing the bot inside the recording with history (the match performance controller) or without. Proposed: with `createDartbotPort()` without history, as WU3 will do; WU4 adds the history and the recordings are remade then.

## Notes after the merge

- One review round, approved without mandatory fixes. Code 217 lines in 6 files without the three fixtures (above the review limit of 200, under the hard limit of 300; accepted by the product owner, as for WU3), tests 111 lines in 2 files. `fixtures/` is excluded from the size measurement since this unit.
- PO decisions 6 Nov, taken during the build: (a) the recordings are made through the backend's own app layer (`src/app/matches.ts`, memory storage, fixed clock, ids and seeds), so the bot plays with history and the stub answers exactly what the real backend answers; this replaces the open decision "without history". (b) Camera darts in the recordings carry only `origin` and `bed`, as contract 1.1.0 allows; the scope line "with detection figures" was from before the visit protocol.
- For WU9: stub mode checks no token (`POST /sessions` without a token answers 201 where the real backend answers 401); the stub serves the same contract, so it should answer 401 too. The test on acceptance 1 checks the required keys of `create`, not the `SessionCreate` schema.
- Plugin: same base-run gap (no submodules in the `git archive` copy).
