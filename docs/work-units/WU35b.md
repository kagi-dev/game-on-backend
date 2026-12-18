# WU35b: the update feed in Client access and getSessionUpdates

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026 (block approved in chat: "write the rest of the units and continue")
Order: 35b (after WU35; with this unit the app follows a game without asking for the whole session each time)

## Outcome

Client access keeps a feed per game and serves it with `getSessionUpdates`: a first call gets a snapshot with a cursor, later calls get the outcomes and changes after their cursor, and every instance serves the same feed.

## Scope

- `BE-37`: migration `access.feed` (game id, a cursor per entry in per-game order, event id unique, the message). An internal Client access route receives the publisher's records (WU35); a record whose event id is already in the feed returns the existing entry and adds nothing.
- `BE-37`, `BE-13`: route `getSessionUpdates` with `after` and `limit`, for the session's own user only (404 `NOT_FOUND` otherwise, as WU29c):
  - Without `after`: Client access takes the current last cursor first, then reads the session through Gameplay, and answers one `SNAPSHOT` with that cursor and `nextCursor` the same.
  - With `after`: the `COMMAND_OUTCOME` and `STATE_CHANGED` messages after it, at most `limit`, and `nextCursor` after the last; an empty page keeps the cursor it was given.
  - A cursor that is unknown or no longer in the feed: one `RESYNC_REQUIRED` with `CURSOR_EXPIRED` and `nextCursor` null.
- Cursors are opaque to the app and scoped to the game.
- `BE-41`: the worker process starts the publisher of WU35 in `src/gameplay/worker-main.ts`, with Client access as its only destination, at the address in the new Gameplay setting `CLIENT_ACCESS_INTERNAL_URL` (locally `http://localhost:3000` in `.env.gameplay.example`, supplied by Cowork). Without the setting the worker starts without the publisher and logs one clear warning at start; play is never held up (BE-41).

## Excluded

- Pruning old feed entries: later; until then every cursor of a game stays valid.

## Acceptance

1. `BE-37` `getSessionUpdates` without `after` on a started session answers a `SNAPSHOT` with the session and a cursor, valid against `UpdatePage`.
2. `BE-37` After a `MANUAL_TURN` and the bot's visit, a call with that cursor answers the `COMMAND_OUTCOME` and `STATE_CHANGED` messages of both, in order; a call with the last `nextCursor` answers an empty page with the same cursor.
3. `BE-37` Two Client access instances on one database answer the same pages for the same cursor.
4. `BE-37` The same record delivered twice to the internal route is in the feed once. A cursor of another game, or an unknown one, gives `RESYNC_REQUIRED` with `CURSOR_EXPIRED` and `nextCursor` null.
5. `BE-13` Another user gets 404 `NOT_FOUND`. Every answer validates against the contract.
6. `BE-41` A worker process started with `CLIENT_ACCESS_INTERNAL_URL` delivers a game's records to Client access's feed, so `getSessionUpdates` shows them without any test calling the publisher; started without the setting, it logs the warning and still accepts inputs.

## Tests

- `BE-37 a first call answers a snapshot with a cursor` (new, integration)
- `BE-37 later calls answer the outcomes and changes after the cursor, and an empty page keeps it` (new, integration)
- `BE-37 every instance serves the same feed` (new, integration)
- `BE-37 a record delivered twice is in the feed once, and an unknown cursor asks for a resync` (new, integration)
- `BE-13 another user cannot read a game's updates` (new, integration)
- `BE-41 the worker starts the publisher with Client access as its destination, or warns without the setting` (new, integration)

## Dependencies

- WU35.

## Review size

Estimate, generous: code about 180 lines in 4 files (`src/access/feed.ts` about 100, `src/access/server.ts` about 50 changed, `migrations/access/002_feed.sql` about 15, the publisher's Client access destination about 15); new tests about 280 lines in 1 integration file; 55 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- No pruning of the feed in release 1, so a cursor stays valid for the life of a game; a retention period is a point for the architect.

Correction 24 November 2026, approved by the product owner: starting the publisher in the worker process and the setting `CLIENT_ACCESS_INTERNAL_URL` (acceptance 6), from the review of WU35. `.env.gameplay.example` is supplied by Cowork; the builder does not change it.
