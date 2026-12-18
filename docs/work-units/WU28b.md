# WU28b: createSession and resolveSessionCreation on /api/v1, idempotent on the caller and the Idempotency-Key

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 28b (after WU28; the first operation that writes through `/api/v1`)

## Outcome

The app creates a session with `POST /api/v1/sessions` and an `Idempotency-Key`. A retry with the same key and payload returns the same session, also after a lost answer; the same key with another payload is refused. `GET /api/v1/session-creations/{creationId}` returns the session created under a key, or `CREATION_UNKNOWN` when there is none.

## Scope

- `BE-07`: Client access gets its own data, as the architecture says (schema `access`): migration `migrations/access/001_creations.sql`, table `access.creations` keyed by the caller's user id and the key, with the payload fingerprint, the game id and the creation time. Entry point `src/access/migrate.ts` (`npm run migrate:access`), like Gameplay's. `start:access` and `migrate:access` read `.env.example` and then `.env.access.example`, which gives Client access its own database role.
- `BE-07`, `BE-02`: route `createSession`. Without a valid token 401; a body outside the contract or without `Idempotency-Key` 400 `INVALID_REQUEST`. Client access records the key in one statement: a new key gets a new game id; a known key with the same fingerprint (SHA-256 of the body, keys in a fixed order, as in WU26) reuses its game id; a known key with another fingerprint answers 409 `IDENTITY_CONFLICT`. Then it calls Gameplay `POST /internal/sessions` of WU28 with the game id, the caller as owner and the body, and sends Gameplay's answer on after `validateResponse`: 201 with the session, or Gameplay's 400 or 409. Gameplay unreachable or answering outside the contract: 503 `DEPENDENCY_UNAVAILABLE`, `retryable` true; the record stays, so a retry creates the same game.
- `BE-07`: route `resolveSessionCreation`. The record of the caller and `creationId` gives the game id; Client access asks Gameplay `GET /internal/sessions/:gameId` and answers 200 with the session. No record, or a record whose session Gameplay does not have, answers 404 `CREATION_UNKNOWN`.
- `verify` runs `migrate:access` after `migrate:gameplay`. The test of Client access's readiness uses Client access's own values.

## Excluded

- Who may read the created session afterwards (`getSession`, access per participant): WU29.
- The update feed in the schema `access`: WU35.
- `.env.example`, `.env.access.example` and `.gitignore`: on main, supplied by Cowork. The builder does not change them.

## Acceptance

1. `BE-07` `POST /api/v1/sessions` with a development token, an `Idempotency-Key` and the contract's X01 example answers 201 with a session in preparation, valid against the contract's `Session`.
2. `BE-07` The same request again answers the same session (same id, revision 0), and Gameplay holds one session. The same key with another body answers 409 `IDENTITY_CONFLICT`. The same key from another user creates that user's own session.
3. `BE-07` When Gameplay cannot be reached, the request answers 503 `DEPENDENCY_UNAVAILABLE` with `retryable` true; once Gameplay is back, the same request answers 201, and `resolveSessionCreation` with the key returns that session.
4. `BE-07` `resolveSessionCreation` with a key the caller never used, or a key of another user, answers 404 `CREATION_UNKNOWN`.
5. `BE-02`, `BE-05` Without a token 401 `UNAUTHENTICATED`; without `Idempotency-Key`, or with a body outside the contract, 400 `INVALID_REQUEST`; a setup outside the scope 400 `UNSUPPORTED_CAPABILITY`. Gameplay is not called for 401 and 400 `INVALID_REQUEST`. Every answer validates against the contract.
6. `BE-15` `npm run migrate:access` creates `access.creations` as the role `gameon_access`, and a second run applies nothing.

## Tests

- `BE-07 createSession answers 201 with a session in preparation, valid against the contract` (new, integration)
- `BE-07 a retry with the same key returns the same session, another body is a conflict, another user is separate` (new, integration)
- `BE-07 after Gameplay was unreachable a retry creates the same session and resolveSessionCreation finds it` (new, integration)
- `BE-07 resolveSessionCreation answers CREATION_UNKNOWN for an unknown key or another user's key` (new, integration)
- `BE-02 createSession refuses a missing token, a missing key, an invalid body and an unsupported setup as the contract says` (new, integration)
- `BE-15 Client access runs its own migrations with its own role` (new, integration)

## Dependencies

- WU28: Gameplay's `POST /internal/sessions` and `GET /internal/sessions/:gameId`.
- WU25 (merged): the initializer (role `gameon_access`) and the migration runner.
- On main before the build: `.env.access.example`.

## Review size

Estimate, generous: code about 170 lines in 6 files (`src/access/server.ts` about 80 changed, `src/access/creations.ts` about 50, `src/access/migrate.ts` about 20, `migrations/access/001_creations.sql` about 10, `package.json` about 4 changed, the access entry point's pool about 10); new tests about 270 lines in 2 integration files; changes to existing tests about 20 lines in 2 files (`test/integration/readyz.test.ts` and where `buildServer` of Client access is called); 50 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- Creation records with Client access, as the architecture says, with the game id fixed at the first request: a retry after a lost answer or an unreachable Gameplay always creates the same game, and Gameplay's own check on the game id (WU28) keeps it to one session.
- `CREATION_UNKNOWN` also for a record without a session (Gameplay refused the setup): proposed, because the contract says such a lookup is unresolved, not a refusal; the app retries with the original key and payload and gets the refusal again.

Decision product owner, 23 November 2026: approved as proposed: creation records with Client access with the game id fixed at the first request, and `CREATION_UNKNOWN` also for a record without a session.
