# WU4: The visit and the command context

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #3)
Order: 4

## Outcome

The app sends one message per visit: the darts with their bed and origin, nothing else. Every command needs a `commandId`; the commands of one session run one at a time in arrival order. After this unit the game API is contract 1.1.0: a complete 501 with the camera or the board plays through `visit` commands, and the engine's provisional commands no longer cross the API.

## Scope

- `BE-23`: `src/app/visit.ts` translates a `VisitSubmission` into engine commands and applies them as one group through the session service, in order. Under `autoscoring`: for each dart `dart` with origin `camera`, the `bed` and an empty detection record (`detection: {}`), then `confirmVisit` by `done`. Under `manualPerDart`: for each dart `dart` with origin `manual` and `bed`; no confirm. The group is all or nothing: at the engine's first rejection nothing of the group is stored and the answer is a plain 400 with the engine's code and message, the session unchanged (BE-03) [PO decision 6 Nov]. A bust or a finish before the last dart is not a rejection: the later darts of the submission are not applied and not reported; `entries` and `outcomes` show what happened [PO decision 6 Nov].
- `BE-23`: a `visit` with a dart whose origin does not fit the session (a `camera` dart in a board session, a `manual` dart in a camera session) answers 400 `invalidRequest` before anything is applied.
- `BE-08`: `commandId` is required; a body without it, or with one shorter than 8 or longer than 64 characters, answers 400 `invalidRequest` before anything is applied. The replay of a known `commandId` (WU3) stays.
- `BE-24`: `src/ports/command-processor.ts`: `CommandProcessor` with `run(sessionId, work)`: runs `work` (a promise-returning function) after the previous work for the same session id has finished. `src/adapters/in-process-processor.ts`: a promise chain per session id, so two commands for one session run one after the other in arrival order and commands for different sessions run concurrently. `matches.command` runs its work through it.
- The app layer's own error: `src/app/errors.ts` with `AppError(status, code, message)`; `src/http/errors.ts` re-exports it, so `src/app` no longer imports from `src/http` (review remark of WU3, three rounds).
- The engine's commands that left the contract (`dart` as a direct command, `addDart`, `adjustDart`, `removeDart`, `redetectDart`, `confirmVisit`, `takeoutReport`, `correctVisit`, `visit` with `total`) are refused on the API with 400 `invalidRequest`; they remain available to `src/app` internally.
- The submodule `vendor/x01-engine` moves to the commit of engine 0.2.1 (a camera dart may carry an empty detection), pinned by the product owner before the build.

## Excluded

- Observations (`POST .../observations`): WU4b.
- Bot history and retries, `POST .../bot`, rematch, list: WU5.
- Validation of every other command shape against the contract: WU9. This unit validates `commandId` and the `visit` shape only.
- A queue adapter behind `CommandProcessor`: later, outside release 1.

## Acceptance

1. `BE-23` Given a board session (manualPerDart) with the human to throw at 501, when a `visit` with `T20, T20, D20` (origin manual) is sent, then the status is 200, `entries` has three `dart` entries in that order, `session.state.visits` has one visit with score 160, the competitor's `remaining` is 341, and `session.seq` has grown by 3 plus the bot's visit when a bot is due.
2. `BE-23` Given a camera session after the bull-off, when a `visit` with three camera darts `T20, S1, S5` is sent, then the engine's entries are `dart`(T20, camera), `dart`(S1, camera), `dart`(S5, camera), `confirmVisit`, in that order, the committed visit has three darts with origin `camera` and no confidence, and the visit's score is 66.
3. `BE-23` Given a board session with 40 remaining and double-out, when a `visit` with `D20, S5, S5` is sent, then the first dart finishes the leg, the outcome `legWon` is in the answer, `entries` has one dart (the two later darts are not applied and not reported) [PO decision 6 Nov], and `session.state.leg` is 2.
4. `BE-23` Given a board session with 40 remaining and double-out, when a `visit` with `T20, S5, S5` is sent, then the first dart is a bust, the outcome `bust` is in the answer, the later darts are not applied, and the competitor's `remaining` is 40 again.
5. `BE-23` Given a camera session, when a `visit` with a `manual` dart is sent, then the status is 400 `invalidRequest` and `session.seq` is unchanged; the same for a `camera` dart in a board session.
6. `BE-08` Given any session, when a command without `commandId` is sent, then the status is 400 `invalidRequest` and nothing is applied; with a `commandId` of 3 characters the same.
7. `BE-08` Given a session where a `visit` with `commandId` `c1-00000001` was accepted, when the same body is sent again, then the status is 200, the body equals the first answer and `session.seq` is unchanged.
8. `BE-24` Given a session at `seq` 0 with the human to throw on the board, when two `visit` commands are sent at the same moment with `expectedSeq` 1 and `expectedSeq` 4, then both answer 200: the second ran after the first and 4 was the next by then. When they are sent with `expectedSeq` 1 and 1, the second answers 409.
9. `BE-24` Given two sessions, when a command for each is sent at the same moment and the first session's storage is slow (a storage adapter with a delay), then the second session's answer arrives before the first.
10. `BE-23` The engine's own commands (`{ type: 'dart', ... }`, `{ type: 'confirmVisit', by: 'done' }`, `{ type: 'visit', total: 100 }`) on the API answer 400 `invalidRequest`.
11. `BE-24` No file in `src/app/` imports from `src/http/` (a test reads the import lines).
12. `BE-08` A full 501 against the dartbot on the board, played through `visit` commands with the engine's route as the throw plan, ends with `matchCompleted`.

## Tests

- `BE-23 a board visit applies three darts in order and scores the visit` (new)
- `BE-23 a camera visit enters the engine as camera darts without a confidence and is closed` (new)
- `BE-23 a finish on the first dart ends the visit and the later darts are not applied` (new)
- `BE-23 a bust on the first dart ends the visit and the later darts are not applied` (new)
- `BE-23 a dart whose origin does not fit the session answers 400 invalidRequest` (new)
- `BE-08 a command without commandId answers 400 invalidRequest` (new)
- `BE-08 a repeated commandId answers the first result and applies nothing` (changed)
- `BE-24 two commands for one session run in arrival order` (new)
- `BE-24 commands for different sessions run concurrently` (new)
- `BE-23 the engine's own commands are refused on the API` (new)
- `BE-24 the app layer does not import from the http layer` (new)
- `BE-08 a full 501 against the dartbot completes through visits` (changed)

## Dependencies

- WU3 merged. Engine 0.2.1 pinned in `vendor/x01-engine` (unit WU39 of x01-engine-cc: `Detection.confidence` optional). WU2, WU4b and WU5 build on this unit.

## Review size

Code 170 lines in 7 files (`src/app/visit.ts` 60, `src/ports/command-processor.ts` 5, `src/adapters/in-process-processor.ts` 20, `src/app/errors.ts` 10, changes in `src/app/matches.ts` 40, `src/http/handlers/sessions.ts` 25, `src/http/errors.ts` 5); new tests 230 lines in 2 files; changes to existing tests 60 lines in 2 files (`test/commands.test.ts`: the commandId test and the full-match test rewritten to visits; `test/api.ts`: a `visit` helper and `commandId` in every call). 55 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- Darts after a bust or finish within one submission: not applied and not reported. Decided by the product owner on 6 November 2026: `voided` is for entries a correction or undo made void; darts that were never applied have no seq, and `entries` plus `outcomes` already tell the app what happened [PO decision 6 Nov].
- A rejection by the engine after at least one applied dart of the same submission: all or nothing. Decided by the product owner on 6 November 2026: a visit is one command, and BE-03 says a 400 leaves the session unchanged [PO decision 6 Nov].
- A `visit` with zero darts under autoscoring: `confirmVisit` alone, which the engine refuses with `noProvisionalVisit`. Proposed: answer 400 with that code; the app should not send an empty visit.

## Notes after the merge

- Two review rounds; round 2 approved without mandatory fixes. Code 111 lines in 7 files, tests 215 lines (149 new).
- Open for the product owner: a `visit` with zero darts passes the shape check (board: 200 with an empty write; camera: 400 `noProvisionalVisit` from the engine). Proposed: refuse it with 400 `invalidRequest` and `minItems: 1` in the contract, in WU9.
- `docs/prd.md` BE-23 and `docs/architecture.md` (flows) still describe the behaviour before the PO decisions of 6 November (voided, partial acceptance); to be updated in the next spec version before WU8.
- The all-or-nothing path (a rejection after an applied dart of the same submission) has no test; the acceptance did not ask for one.
- Plugin: `rood --tegen base` uses `git archive` and has no submodules; the base run was done by hand in the scratchpad (all 12 new tests fail on an assert on 6193de4). For evolve-build 0.2.2.
