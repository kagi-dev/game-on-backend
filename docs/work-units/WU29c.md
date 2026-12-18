# WU29c: getSession, listSessions, submitSessionCommand and getCommandStatus on /api/v1, for the session's own user only

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 29c (after WU29b; with this unit the app can create, prepare, start and read a session)

## Outcome

The app reads a session and the list of its sessions, sends preparation and lifecycle actions, and resolves a command, all through `/api/v1`. Only the user who owns a session can see or change it; for anyone else it does not exist.

## Scope

- `BE-13`: Gameplay's internal routes take the caller's user id from Client access. A session of another user answers 404 `NOT_FOUND`, as if it did not exist. In release 1 a session has one user: its owner, the user of the `SELF` member.
- `BE-11`: `getSession` through Gameplay `GET /internal/sessions/:gameId` (WU28) with the caller. `listSessions` through a new Gameplay route over the owner's sessions, newest first, with the contract's `SessionPage`, `cursor`, `limit`, `game` and `status`.
- `BE-33`, `BE-31`: `submitSessionCommand` validates the body against the contract's `SessionCommand` and sends it to Gameplay's internal admission (WU27b) with the kind `SESSION_COMMAND` and the caller; Gameplay's 200, 202, 404 or 409 goes on after `validateResponse`.
- `BE-31`: `getCommandStatus` through Gameplay's internal status query (WU27b), with the access check; an unknown command answers 404 `COMMAND_UNKNOWN`.
- Every route: 401 without a valid token, 400 `INVALID_REQUEST` for a request outside the contract, 503 `DEPENDENCY_UNAVAILABLE` when Gameplay cannot be reached or answers outside the contract.
- `BE-11`, `BE-43`: the names in the contract's `SessionSummary` (`competitorNames`) come from the backend, never from the app: a `SELF` competitor is "You" [proposal] until the player profile with the nickname exists (BE-43, OP-7), then the nickname; a `GUEST` its member name; a `DARTBOT` "Dartbot lvl <level>", as in the design. A `name` the app sends in `CompetitorSetup` is not used for a `SELF` competitor.
- Review remarks of WU28b: when Client access's own database fails, every `/api/v1` route answers 503 `DEPENDENCY_UNAVAILABLE` with `retryable` true, never a bare 500; and a test for the approved decision that `resolveSessionCreation` answers `CREATION_UNKNOWN` for a record whose session Gameplay refused.

## Excluded

- `submitInput`: WU30. The update feed: WU35.

## Acceptance

1. `BE-11` A user creates a session (WU28b), reads it with `getSession` and finds it with `listSessions`; both answers validate against the contract.
2. `BE-13` Another user gets 404 `NOT_FOUND` on `getSession`, `submitSessionCommand` and `getCommandStatus` of that session, and does not see it in `listSessions`.
3. `BE-33` Through `/api/v1`: `SET_READY` for the `SELF` competitor, then `START`, each answer 200 with `ACCEPTED` (or 202 and then `ACCEPTED` through `getCommandStatus`); `getSession` then shows `ACTIVE`.
4. `BE-11` `listSessions` with `status=ACTIVE` shows only active sessions; with `limit=1` it answers one session and a cursor that gives the next.
5. `BE-02` Without a token 401; a `SessionCommand` outside the contract 400 `INVALID_REQUEST`, without reaching Gameplay; an unknown command id 404 `COMMAND_UNKNOWN`. Every answer validates against the contract.
6. `BE-02` With Client access's database unreachable (a wrong address in the test), `createSession` and `resolveSessionCreation` answer 503 `DEPENDENCY_UNAVAILABLE` with `retryable` true, valid against the contract.
7. `BE-07` A `createSession` with a `REMOTE` member answers 400 `UNSUPPORTED_CAPABILITY`; `resolveSessionCreation` with that key then answers 404 `CREATION_UNKNOWN`.
8. `BE-11` In `listSessions`, a session of a `SELF`, a `GUEST` named "Sam" and a `DARTBOT` of level 10 shows the names "You", "Sam" and "Dartbot lvl 10", also when the app sent another `name` for the `SELF` competitor.

## Tests

- `BE-11 getSession and listSessions answer the user's own session` (new, integration)
- `BE-13 another user's session does not exist for the caller` (new, integration)
- `BE-33 a session is made ready and started through /api/v1` (new, integration)
- `BE-11 listSessions filters on status and pages with a cursor` (new, integration)
- `BE-02 the session operations refuse a missing token, an invalid body and an unknown command as the contract says` (new, integration)
- `BE-02 a failing Client access database answers 503 DEPENDENCY_UNAVAILABLE` (new, integration)
- `BE-07 a creation Gameplay refused resolves as CREATION_UNKNOWN` (new, integration; pin: green on the base by nature, the behaviour exists since WU28b)
- `BE-11 competitor names until the nickname exists [proposal]` (new, integration)

## Dependencies

- WU29 and WU29b: the lifecycle commands and the view. WU28b: creation through `/api/v1`.

## Review size

Estimate, generous: code about 190 lines in 3 files (`src/access/server.ts` about 110 changed, `src/gameplay/server.ts` about 60 changed, `src/gameplay/store.ts` about 20 for the list); new tests about 280 lines in 1 integration file; 55 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- No access answers 404 `NOT_FOUND`, not 403, so a caller cannot find out that a session exists. The contract's `NotFound` allows this ("absent or unavailable to the caller").
- The session's user is its owner in release 1; more users per session come with remote play, after release 1.

Decision product owner, 23 November 2026: approved as proposed: no access answers 404 `NOT_FOUND`; the owner is the session's user in release 1.

Addition 23 November 2026, approved by the product owner: two review remarks of WU28b (a failing Client access database answers 503, and a test for `CREATION_UNKNOWN` after a refused creation), acceptance lines 6 and 7.

Correction 23 November 2026, approved by the product owner during the build: the competitor names of the session list come from the backend (acceptance 8). "You" for the user is a proposal until the player profile with the nickname exists; the onboarding makes the nickname mandatory, and storing it in the backend needs the contract extension of OP-7 with the architect.
