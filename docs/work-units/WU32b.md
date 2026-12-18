# WU32b: a bot that missed its deadline throws again, and command ids for generated commands are reserved

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026 (block approved in chat: "write the rest of the units and continue")
Order: 32b (after WU27d; fixes two remarks of the WU32 review before the first delivery)

## Outcome

A match never stays stuck with the bot to throw. When a bot visit expires, for example because no worker ran for 15 seconds, Gameplay admits it again, with the darts it already sampled for that moment. The app can no longer use a command id that the backend uses for generated commands.

## Scope

- `BE-09`: recovery (WU27b) also looks at every `ACTIVE` session where the engine says a `DARTBOT` is to throw and the game has no pending command. When the last generated command for that moment (the revision that made the bot due) has expired, it admits a new generated command for the same moment, `bot-<revision>-<attempt>` with the next attempt number, and dispatches it. The handler of WU32 uses the darts stored for that moment if there are any, so the bot never samples twice for the same moment.
- `BE-08`: command ids starting with `bot-` are reserved for generated commands. Client access refuses an app command (`submitInput`, `submitSessionCommand`, `correctInput`) whose `commandId` starts with `bot-` with 400 `INVALID_REQUEST`, without reaching Gameplay.

## Excluded

- Changing the 15-second deadline (A3, the architect's).

## Acceptance

1. `BE-09` In a manual match against the bot: with no worker running, the bot's command expires after its deadline; once a worker runs again, recovery admits `bot-<revision>-2`, the bot's visit is committed, and the human is to throw. The dartbot was asked once for that moment.
2. `BE-09` A second recovery pass while the new attempt is pending admits nothing more.
3. `BE-08` `submitInput` and `submitSessionCommand` with `commandId` `bot-7` answer 400 `INVALID_REQUEST`, valid against the contract, and Gameplay records nothing.

## Tests

- `BE-09 an expired bot visit is admitted again with the same darts` (new, integration)
- `BE-09 recovery admits one new attempt at a time` (new, integration)
- `BE-08 command ids starting with bot- are reserved for the backend` (new, integration)

## Dependencies

- WU32 (merged), WU27b (merged), WU27d.

## Review size

Estimate, generous: code about 90 lines in 3 files (`src/gameplay/recovery.ts` about 45, `src/gameplay/bot.ts` about 25, `src/access/server.ts` about 15); new tests about 200 lines in 1 integration file; 35 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- The reserved prefix `bot-`: proposed because it is the prefix WU32 already uses; a more general prefix can follow when more generated commands come.
