# WU8: File storage and the local run

Spec version: PRD 0.3 (6 November 2026), architecture 0.4 (6 November 2026) · spec hash f18d79d1d646
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #9)
Order: 8 (after WU7; after the update of evolve-build to 0.2.2 and of PRD and architecture)

## Outcome

The backend keeps matches and players on disk and survives a restart: a match started before the restart continues after it with the next `expectedSeq`. `npm start` runs it on a laptop or a test server with the file adapter, and the README says how in five lines. This is what the app team runs against from Monday 9 November.

## Scope

- `BE-15`: `src/adapters/file-storage.ts` implements the whole `Storage` port on a directory: `sessions/<sessionId>.json` (the `StoredSession` as the memory adapter holds it, including the recorded `commands`), `players/<playerId>.json`, `observations/<sessionId>/<observationId>.json`. Every write goes to a temporary file in the same directory and is renamed into place, so a reader never sees a half-written file. `putSession` reads the stored file, checks that its `entries.length` is `expectedSeq` (absent file: `null`), and writes; it answers `false` when the check fails. `listSessions` reads the owner's sessions from the directory (no index in release 1). `putObservation` writes only when the file does not exist. The adapter creates the directories on first use.
- `BE-16`: a session and a player written by one adapter instance are read by a new instance on the same directory, with the same `seq`, entries, state, recorded `commands` and `updatedAt`.
- `BE-19`: `src/server.ts` reads `GAMEON_MODE` (`file`, `memory` or `stub`; default `file`), `GAMEON_DATA` (the directory of the file adapter; default `./data`, which `.gitignore` already excludes) and `PORT` (default 3000). The server is the only file that reads environment variables. `npm start` runs `dist/src/server.js` after `npm run build`; `scripts/smoke.mjs` starts the built server in `memory` mode and in `stub` mode as it does now (no `data/` left behind by verify).
- `README.md` gets a section "Running it" of at most five lines: Node 22 LTS, `git clone` with `--recurse-submodules` (or `git submodule update --init --recursive` after a plain clone), `npm ci`, `npm run verify`, `npm run build && npm start` with the three environment variables, and `GAMEON_MODE=stub` for the stub. One more line names the development token rule (any non-empty bearer token is a player).

## Excluded

- The database adapter (BE-21) and the queue adapter (BE-24); hosting and deployment.
- A file lock across processes: release 1 runs one process, and the `CommandProcessor` serialises the commands of a session inside it (see Open decisions).
- Migration of stored files between versions: `engineVersion` is in every session; a format change is a later unit.

## Acceptance

1. `BE-15` Given a file adapter on an empty temporary directory, when a session is created through `matches.create` and then read with `getSession`, then the record is equal to what the memory adapter would return, and `sessions/<id>.json` exists.
2. `BE-15` Given a stored session at `seq` 3, when `putSession` is called with `expectedSeq` 2, then it answers `false` and the file is unchanged; with `expectedSeq` 3 it answers `true` and the file has the new record.
3. `BE-15` Given a player written with `putPlayer`, when it is read with `getPlayer` from a new adapter instance, then it is equal; the same for an observation batch and `listObservations`, and a second `putObservation` with the same `observationId` leaves the first file as it is.
4. `BE-16` Given a backend started with the file adapter on a temporary directory, a session created and two visits sent, when the server is closed and a new server is started on the same directory, then `GET /sessions/{id}` answers the same `seq`, entries, state and `updatedAt`, a third visit with the next `expectedSeq` is accepted, and a repeated `commandId` of the first visit answers the recorded `SessionUpdate`.
5. `BE-16` Given the same, when `GET /sessions` is called after the restart, then the session is listed; and `GET /me` after the restart answers the player written before it.
6. `BE-15` Given a write that is interrupted (the temporary file exists, the rename did not happen), when the adapter reads the session, then it reads the last complete file and ignores the temporary file.
7. `BE-19` Given `GAMEON_MODE=file` and `GAMEON_DATA` pointing at a temporary directory, when `node dist/src/server.js` is started on a free port (as the smoke test does), then `GET /health` answers 200 and `POST /sessions` writes a file under that directory; `npm run verify` leaves no `data/` directory in the repo.
8. `BE-19` The README section "Running it" has at most five numbered lines plus the token line, and names `--recurse-submodules`.

## Tests

- `BE-15 the file adapter stores a session as the memory adapter does` (new)
- `BE-15 the file adapter writes only at the expected seq` (new)
- `BE-15 players and observations survive a new adapter instance` (new)
- `BE-16 a match continues after a restart with the next expectedSeq and the recorded commands` (new)
- `BE-16 the list and the player are there after a restart` (new)
- `BE-15 a half-written temporary file is ignored` (new)
- `BE-19 the built server runs with the file adapter on GAMEON_DATA` (new, in `test/server.test.ts` or in `scripts/smoke.mjs` with an assertion)
- `BE-19 the README says how to run it in five lines` (new)
- `test/api.ts`: `startApi` takes a storage (changed)

## Dependencies

- WU7 merged (players in the `Storage` port).
- PRD 0.3 and architecture 0.4 (the spec update: PO decisions of 6 November on the visit, the engine pin 0.2.1, Node 22 LTS on the server, "X01 match" in goal 1, the defaults of `PORT` and `GAMEON_MODE`).
- evolve-build 0.2.2 installed and `.build/bin/build.mjs` updated in this repo.

## Review size

Code 150 lines in 4 files (`src/adapters/file-storage.ts` 110, `src/server.ts` 15 changed, `scripts/smoke.mjs` 10, `README.md` 10); new tests 200 lines in 2 files (`test/file-storage.test.ts`, `test/restart.test.ts`); changes to existing tests 10 lines in 1 file (`test/api.ts`). 45 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- `putSession` on files is a read, a check and a rename, not one atomic step. Within one process the `CommandProcessor` runs the commands of a session one at a time, so two writes at the same `expectedSeq` cannot interleave; across two processes on one directory they could. Decided by the product owner on 6 November 2026: accept for release 1 (one process by decision), state it in the adapter's header comment, and leave the cross-process guarantee to the database adapter (BE-21). Tests on BE-17 stay on the memory adapter and the processor.
- The default mode of `npm start` becomes `file` (BE-19 asks for the file adapter); the tests and the smoke test keep `memory`. Decided by the product owner on 6 November 2026: yes.
- `listSessions` reads every session file of the directory and filters on the owner. With hundreds of matches that is fine for the beta; an index per owner is a later unit if measurements ask for it. Decided by the product owner on 6 November 2026: yes.

Decision product owner, 6 November 2026: approved; the version check of the file adapter holds within the one process of release 1 (cross-process with the database adapter), `npm start` defaults to the file adapter, the list reads the owner's files without an index.

## Notes after the merge

- Two review rounds (round 1: the file-mode check moved from a test on the source to the smoke test on the built server, as the unit allowed; round 2 approved). Code 114 lines in 4 files, tests 151 lines in 4 files.
- Base run with evolve-build 0.2.3: six tests `nieuweModule` (they import the new adapter), two on behaviour; `ok: false` only because this unit listed the helper `test/api.ts` as a line under "Tests", which the tool reads as a test name. Helper changes go under Review size from now on, not under Tests.
- For WU9b (PO, 6 Nov): an unknown `GAMEON_MODE` must refuse to start with a clear error instead of falling back to `memory`; the smoke test must only check that verify itself leaves no `data/`, not fail on a `data/` the user made with `npm start`.
- `listObservations` on files returns `readdir` order, the memory adapter insertion order; no requirement leans on it. File names are `encodeURIComponent` of the id (assumption recorded by the builder).
