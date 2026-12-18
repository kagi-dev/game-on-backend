# WU7: Players and the catalogue

Spec version: PRD 0.2 (6 November 2026), architecture 0.3 (6 November 2026) · spec hash bb9d966f43f2
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #8)
Order: 7 (after WU6)

## Outcome

The app knows who is playing and what it may set up. A token resolves to a Game On player, a first-time player is created on the fly, the profile can be completed, and the catalogue of games comes from the engine and the dartbot instead of being typed in.

## Scope

- `BE-04`: `src/app/players.ts` with `getMe` and `updateMe`.
  - `GET /me` resolves the bearer token through the `Identity` port and reads the player record through `Storage`. A token seen for the first time creates the record: `playerId` from the port, `externalUserId` from the port, `displayName` empty, `onboarded: false`, no `profile`. Answers the `Player` of the contract.
  - `PATCH /me` takes a `PlayerProfileInput` (`displayName` and the `PlayerProfile` fields `country`, `dartSetup`, `preferredBotLevel`), merges it into the record, sets `onboarded: true` and answers the updated `Player`. An input with a field outside the contract, a `displayName` that is not a non-empty string, a `preferredBotLevel` outside 1 to 19, or a `dartSetup` field of the wrong type answers 400 `invalidRequest` and changes nothing.
- `BE-05`: the `Identity` port's `Player` gains `externalUserId`; the development adapter fills it with the token itself (a development token is a user name, not a secret). The `Storage` port gains `getPlayer(playerId)` and `putPlayer(record)`; the memory adapter implements both.
- `BE-06`: `GET /games` answers `{ games }` built in `src/app/catalogue.ts` from the engine's `catalogue()` and the dartbot's levels: per game `game`, `startScore` (the engine's `{ min, max }`), `inRules`, `outRules`, `formats` (the engine's kinds), `competitors`, `inputMethods`, and `botLevels` as `{ min, max }` from the dartbot's `BOT_LEVELS` (1 to 19). Nothing is typed in by hand; a change in the engine or the bot changes the answer.
- `src/http/handlers/identity.ts` and `src/http/handlers/catalogue.ts`; both routes need a valid token (401 otherwise), as every call does.

## Excluded

- The token adapter against the Dartshopper login layer (BE-22).
- `GET /me/statistics` (BE-20).
- Validation of request and response bodies against the contract beyond the checks named here (WU9).

## Acceptance

1. `BE-04` Given a token never seen before, when `GET /me` is called, then the status is 200 and the body is a `Player` with `onboarded: false`, an empty `displayName`, the `playerId` the identity port gives for that token, and no `profile`; a second `GET /me` with the same token answers the same `playerId`.
2. `BE-04` Given a player, when `PATCH /me` is called with `{ displayName: 'Wijnand', country: 'NL', preferredBotLevel: 9 }`, then the status is 200, the body has those values and `onboarded: true`, and `GET /me` afterwards answers the same.
3. `BE-04` Given an onboarded player, when `PATCH /me` is called with `{ preferredBotLevel: 12 }` only, then `displayName` and `country` are unchanged and `preferredBotLevel` is 12.
4. `BE-04` Given any player, when `PATCH /me` is called with `{ nickname: 'x' }`, with `{ displayName: '' }`, or with `{ preferredBotLevel: 20 }`, then the status is 400 `invalidRequest` and `GET /me` is unchanged.
5. `BE-05` Given the development adapter and the token `bas`, when the player is resolved, then `externalUserId` is `bas` and `playerId` is the same on every call.
6. `BE-06` Given the catalogue, when `GET /games` is called, then the body has one game `X01` whose `startScore`, `inRules`, `outRules`, `formats`, `competitors` and `inputMethods` deep-equal the engine's `catalogue().games[0]` fields, and `botLevels` is `{ min: 1, max: 19 }` from the dartbot's `BOT_LEVELS`.
7. `BE-04` Given no token, when `GET /me`, `PATCH /me` or `GET /games` is called, then the status is 401 `unauthorized`.

## Tests

- `BE-04 a first-time token creates the player with onboarded false` (new)
- `BE-04 PATCH /me completes the profile and sets onboarded` (new)
- `BE-04 PATCH /me merges a partial input` (new)
- `BE-04 PATCH /me refuses a field outside the contract, an empty name or a bot level outside 1 to 19` (new)
- `BE-05 the development adapter maps a token to one player with the token as externalUserId` (new)
- `BE-06 GET /games comes from the engine's catalogue and the dartbot's levels` (new)
- `BE-04 /me and /games need a token` (new)
- `test/api.ts`: `me()` and `games()` helpers (changed)

## Dependencies

- WU6 merged (order only; no code dependency).
- Contract 1.1.1 (in the repo since 6 November 2026): `GameDefinition` follows the engine and the dartbot, and the statistics response is nullable. The contract is not part of the spec hash.

## Review size

Code 140 lines in 9 files (`src/app/players.ts` 60, `src/app/catalogue.ts` 20, `src/http/handlers/identity.ts` 15, `src/http/handlers/catalogue.ts` 10, `src/ports/identity.ts` 3, `src/ports/storage.ts` 10, `src/adapters/memory-storage.ts` 12, `src/adapters/dev-identity.ts` 3, `src/server.ts` 5); new tests 180 lines in 2 files (`test/players.test.ts`, `test/catalogue.test.ts`); changes to existing tests 15 lines in 1 file (`test/api.ts`). 45 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- `GameDefinition` in contract 1.1.0 asks for `startScores` as a list of integers, `formats` as objects with `toWin` or `setsToWin`/`legsToWinSet`, and `botLevels`. The engine's catalogue gives a start score range (`{ min: 2, max: 9999 }`) and the format kinds (`legs`, `sets`); the lengths are free numbers the app chooses. Listing `[301, 501, 701, 1001]` would be typing it in by hand, against BE-06. Decided by the product owner on 6 November 2026: contract 1.1.1 lets `GameDefinition` follow the engine (`startScore: { min, max }`, `formats: [legs, sets]`, plus `competitors` and `inputMethods`), with `botLevels` from the dartbot. The app shows the usual start scores as its own choice within the range. Release 1 plays the whole of X01; the app offers the usual start scores and lengths within the engine's range.
- `displayName` of a first-time player: empty until the app completes the profile. Decided by the product owner on 6 November 2026: yes; the app shows onboarding when `onboarded` is false and never shows an empty name.

Decision product owner, 6 November 2026: approved; the catalogue follows the engine and the dartbot (contract 1.1.1), a first-time player has an empty display name.

## Notes after the merge

- One review round, approved without mandatory fixes. Code 115 lines in 9 files, tests 92 lines in 3 files.
- PO decision 6 Nov, taken during the build: `src/app/catalogue.ts` imports `BOT_LEVELS` directly from `vendor/dartbot/src/bron/constants/botLevels.ts` (read only), the one exception to the rule that the submodules are used through their `index.ts`; recorded in `CLAUDE.md`. Asked of Harm: export the levels from the dartbot's `index.ts`, so the exception goes with the next submodule update.
- For WU9b (PO question from the review): a valid `PATCH /me` sets `onboarded: true` even when the player still has an empty `displayName` (`{}` or a bot level only). Proposed: `onboarded` becomes true only when `displayName` is non-empty after the merge.
- For WU9: `country` is not type-checked by hand (`{ country: 123 }` passes); the contract schema will refuse it.
- Plugin: same base-run gap.
