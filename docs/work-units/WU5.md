# WU5: Bot, rematch, list

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #5)
Order: 5

## Outcome

The bot plays like the dartbot on the phone: with its earlier visits of the match as history for the match performance controller, and with up to three retries on a fault. A completed match can be played again, and a player sees their matches.

## Scope

- `BE-09`: the dartbot is created with the history provider, ported from `game-on-x01/src/game/controller.ts` (`visitsOf` and the `loop.thrown` list): the bot's confirmed visits of this match before the request, from the state after the human's command, plus the visits it threw earlier in the same bot loop. A bot fault is retried up to three times with `playBot`; after that the human input stands and the `SessionUpdate` carries `bot: { fault, message }`.
- `BE-09`: `POST /sessions/{id}/bot` with `commandId` and `expectedSeq`: plays the due bot turn again (409 on a wrong `expectedSeq`, 400 with the engine's code on a closed session; on an open session where the human is to throw, 200 with an empty `SessionUpdate`, the engine's own answer [PO decision 6 Nov]).
- `BE-10`: `POST /sessions/{id}/rematch` with `commandId`: `service.rematch` with a fresh `sessionId` and `seed` from `Ids`, `actor` = the player, `calibration` carried over under `autoscoring`; only for a completed match (400 with the engine's code otherwise); the bot's first turn played when due; 201 with the `SessionUpdate`. The new session has the same owner.
- `BE-11` (list): `GET /sessions` answers the player's sessions newest first as `SessionSummary` (sessionId, status, createdAt, updatedAt, competitors, config, inputMethod, result when completed), with the `status` filter and `limit`/`cursor` paging (cursor = base64 of `updatedAt` plus `sessionId` of the last item). The storage port gets `listSessions(ownerPlayerId)`.
- Contract 1.1.0 already gives `POST .../bot` and `POST .../rematch` a `commandId`; this unit enforces it.

## Excluded

- Route, statistics, log, abandonment: WU6.
- Bot levels and the bot's own rules: the dartbot package, unchanged.

## Acceptance

1. `BE-09` Given a board match against the dartbot where the human and the bot have each thrown one visit, when the human's second visit is sent and the bot is due again, then the dartbot receives a history with exactly the bot's one earlier visit (`remaining` before it and its three beds), observed through a recording `BotPort` wrapped around the real one. [Wording corrected after the merge, 6 Nov: the earlier text had the human throw a third visit while the bot was due; the test follows this reading.]
2. `BE-09` Given a bot port that fails twice and then succeeds, when the human's visit completes, then the answer contains the bot's visit and no `bot` fault, and the port was called three times.
3. `BE-09` Given a bot port that always fails, when the human's visit completes, then the answer is 200 with the human's entries, `bot.fault` set, and the session at the human's `seq`; then `POST .../bot` with the next `expectedSeq` and a port that succeeds answers 200 with the bot's visit.
4. `BE-09` Given a session where no bot is due, when `POST .../bot` is called, then the status is 400 with the engine's code.
5. `BE-10` Given a completed match (camera, calibration `calibrated`), when `POST .../rematch` is called, then the status is 201, the new session has a fresh `sessionId` and `seed`, the same competitors and config, `calibration: calibrated`, the same owner, and `seq` 0 or the bot's first visit when the bot starts.
6. `BE-10` Given an open match, when `POST .../rematch` is called, then the status is 400 with the engine's `notCompleted`.
7. `BE-11` Given player A with three sessions and player B with one, when A calls `GET /sessions`, then the body lists A's three newest first and not B's; with `status=completed` only the completed one; with `limit=2` two items and a `nextCursor` that yields the third.

## Tests

- `BE-09 the dartbot receives its earlier visits of the match as history` (new)
- `BE-09 a bot fault is retried and succeeds on the third try` (new)
- `BE-09 after three bot faults the human input stands and POST bot plays the turn later` (new)
- `BE-09 POST bot with no bot due answers 400` (new)
- `BE-10 rematch of a completed camera match carries the calibration and a fresh seed` (new)
- `BE-10 rematch of an open match answers 400 notCompleted` (new)
- `BE-11 GET /sessions lists the player's sessions newest first with filter and paging` (new)

## Dependencies

- WU4 merged (visits and the processor); WU4b independent.

## Review size

Code 170 lines in 5 files (`src/app/bot.ts` 50, changes in `src/app/matches.ts` 60, `src/adapters/memory-storage.ts` 15, `src/http/handlers/sessions.ts` 35, `src/ports/storage.ts` 10); new tests 220 lines in 2 files; changes to existing tests 20 lines in 1 file (`test/api.ts`). 55 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- The cursor of `GET /sessions`: `updatedAt` plus `sessionId`, base64. Proposed: yes; opaque to the app.

## Notes after the merge

- Three review rounds (round 1 and 2 on the base run evidence and the rematch replay; round 3 approved without mandatory fixes). Code 192 lines in 6 files, tests 155 lines in 2 files.
- PO decision 6 Nov: `POST .../bot` passes the engine through; no own `botNotDue` code. Acceptance 1 reworded (see above).
- For WU9 or a small follow-up: `rematch` writes the new session before the `commandId` is recorded on the completed one and does not check the result of `putSession`; swap the order so a repeated `commandId` can never make a second session. `limit` outside 1-100 is clamped silently and an invalid `cursor` gives no 400; the contract says nothing about either.
- `apply` in `src/app/bot.ts` lets the engine run the human's command twice (once for the history state); correct, double work per human visit. Revisit only if it shows in measurements.
- `status=abandoned` in `GET /sessions` yields nothing until WU6.
- Plugin: same base-run gap as WU4 and WU4b (no submodules in the `git archive` copy); manual base run with full TAP output in the progress.
