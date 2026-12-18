# WU24b: listGames and getGameDefinition on /api/v1, with the bearer token and the route to Gameplay

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 24b (after WU24; the API side of the catalogue)

## Outcome

The app can call `GET /api/v1/games` and `GET /api/v1/games/{gameCode}` on Client access with a bearer token and get the X01 definition exactly as the contract describes it. Client access checks the token, forwards the call to Gameplay over its internal interface and checks the answer against the contract before it sends it on.

## Scope

- `BE-05`: the `Identity` port in `src/shared/identity.ts`: `resolve(token): Promise<{ userId: string } | null>`. The development adapter `src/access/dev-identity.ts` accepts only the tokens in `DEV_TOKENS` (pairs `token:userId`, comma-separated) and resolves them to their user. Which adapter runs is set by `IDENTITY_MODE`; in this unit only `dev` exists, and without `IDENTITY_MODE` the process does not start. The Dartshopper adapter follows in WU36.
- `BE-06`, `BE-02`: Client access routes `listGames` and `getGameDefinition`. Without a valid bearer token: 401 with the contract's `Error`, code `UNAUTHENTICATED`. With one: the call goes to Gameplay at `GAMEPLAY_INTERNAL_URL` (architecture A1); Gameplay's answer (200 or 404 `NOT_FOUND`) is checked with `validateResponse` and sent on unchanged. When Gameplay cannot be reached or answers outside the contract: 503 with code `DEPENDENCY_UNAVAILABLE`, `retryable` true. `gameCode` must be one of the contract's `GameCode` values; another value answers 400 `INVALID_REQUEST`.
- Review remark of WU24: `src/shared/health.ts` no longer imports from `src/gameplay`. Each process passes its versions to `registerHealth`: Gameplay passes the backend, engine and dartbot versions (BE-01 is met there, where the engine lives), Client access passes the backend version.
- Configuration: `GAMEPLAY_INTERNAL_URL`, `IDENTITY_MODE` and `DEV_TOKENS` in `src/shared/config.ts` and `.env.example` (local values only).

## Excluded

- The Dartshopper token adapter: WU36.
- Any other operation of `api/v1`.
- Authorization beyond a valid token (who may see which session): WU29.

## Acceptance

1. `BE-06` With a valid development token, `GET /api/v1/games` on Client access answers 200 with one game, X01, and the body validates against the contract's `listGames` response.
2. `BE-06` `GET /api/v1/games/X01` answers 200 with the X01 definition; `GET /api/v1/games/CRICKET` answers 404 with code `NOT_FOUND`; `GET /api/v1/games/DARTS` answers 400 with code `INVALID_REQUEST`. Every answer validates against the contract.
3. `BE-05` Without a token, with a token that is not in `DEV_TOKENS`, or with a malformed `Authorization` header, both operations answer 401 with code `UNAUTHENTICATED`, and Gameplay is not called.
4. `BE-05` Client access refuses to start when `IDENTITY_MODE` is missing or has a value other than `dev`.
5. `BE-02` When Gameplay cannot be reached, both operations answer 503 with code `DEPENDENCY_UNAVAILABLE` and `retryable` true, valid against the contract.
6. `BE-01` Gameplay's `/livez` answers the backend, engine and dartbot versions; Client access's `/livez` answers the backend version; `src/shared/` imports nothing from `src/access`, `src/gameplay`, `src/scoring` or `src/reporting`.

## Tests

- `BE-06 listGames on api/v1 answers the X01 definition, valid against the contract` (new)
- `BE-06 getGameDefinition answers X01, 404 NOT_FOUND for another game and 400 INVALID_REQUEST for an unknown code` (new)
- `BE-05 a request without a valid bearer token answers 401 UNAUTHENTICATED and does not reach Gameplay` (new)
- `BE-05 Client access does not start without a known identity mode` (new)
- `BE-02 an unreachable Gameplay answers 503 DEPENDENCY_UNAVAILABLE, retryable` (new)
- `BE-01 shared code imports no service folder` (new)
- `BE-01 livez answers 200 with the backend, engine and dartbot versions, outside /api/v1` (changed: Gameplay answers the three versions, Client access the backend version)

## Dependencies

- WU24 (merged): the X01 definition in Gameplay and its internal interface.

## Review size

Estimate, generous: code about 190 lines in 7 files (`src/shared/identity.ts` about 15, `src/access/dev-identity.ts` about 30, `src/access/server.ts` about 80 changed, `src/shared/health.ts` about 15 changed, `src/gameplay/server.ts` about 5 changed, `src/shared/config.ts` about 15, `.env.example` 4); new tests about 230 lines in 2 files (integration with both processes on free ports); changes to existing tests and helpers about 30 lines in 3 files (`test/access.test.ts`, `test/gameplay.test.ts`, `test/new-code.test.ts`, found with grep on `livez`, `registerHealth` and `loadConfig`); 50 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- Development tokens: proposed a fixed list in `DEV_TOKENS` (for example `local-token-1:user-1,local-token-2:user-2` in `.env.example`) instead of accepting any token, so tests can show a rejected token and staging never accepts an arbitrary one.

Decision product owner, 23 November 2026: approved, with the fixed list of development tokens in `DEV_TOKENS`, and the engine and dartbot versions reported by Gameplay's `/livez` only.
