> **Version:** 0.5.2, 23 November 2026. **Status:** approved. Derived from the API contract `api/v1/openapi.yaml` 1.0.0 of the architect (`getsales-bv/gameon-architecture`, commit `c2a84fc`), which is frozen. Version 0.5.2: the engine and the dartbot stay submodules in this repository; the architect moves them to `src/gameplay/X01/` when he merges this repository into `game-on-backend` (OP-6); no requirement changed. Version 0.5.1: the figures of player statistics and leaderboards, which matches count, the name on a leaderboard and the content of an export (BE-20, BE-39, BE-40, OP-3 closed), the engine and the dartbot as local modules (OP-6 closed by the architect), and the player profile kept in Game On (BE-43), whose operations wait for a contract extension (OP-7). Version 0.5.0: the backend is rebuilt on the architect's contract and architecture instead of its own contract `api-spec/openapi.yaml` 1.2.0-draft, with durable storage and per-game command ordering for more than one instance (decisions of the product owner and the architect, 23 November 2026; record in `docs/intake/2026-11-23-revision.md`). Version 0.4.1: the engine pinned at tag `v0.3.0` (WU22); no requirement changed. Version 0.4.0: the full score comes back as a third input method (BE-29), and the engine at 0.3.0 with rules version 2 for new matches: checkout attempts and Double-out routes as the product owner decided on 21 November 2026 (BE-30). Version 0.3.4: the engine pinned at tag `v0.2.3` (a bot dart may carry its landing point, WU41 in the engine, WU19 here) and the engine repository under `getsales-bv`; no requirement changed. Version 0.3.3: a visit replaces an open provisional visit after an undo (BE-27) and the bot's landing point in the dart record (BE-28), both asked by the autoscoring owner on 16 and 17 November 2026 from the first camera test against the backend. Version 0.3.2: the engine at 0.2.2 (an added dart may open a camera visit) and the dartbot at `f05fca6` (the realistic bot), observations for a bull-off dart and the `found` flag (BE-25), and the export of observations for training (BE-26). Version 0.3.1: the contract reference only (1.1.3 adds `EngineCommand` for the log entries and the 400 of `GET /sessions`; no requirement changed). Version 0.3: the product owner's decisions during the builds of WU4 to WU7 (a visit is all or nothing, darts after a bust or finish are not reported, `POST .../bot` passes the engine through, the catalogue follows the engine and the dartbot, a null statistic for an abandoned session), the engine pinned at 0.2.1, mixed visits and the observation batch as the autoscoring owner asked (BE-23, BE-25), Node 22 LTS on the server and the defaults of the local run (BE-19). Earlier: the protocol per visit (BE-23), autoscoring observations as a separate flow (BE-25), `commandId` required and the command order (BE-08, BE-24), one manual entry (the drawn board) and no visit totals, after the architect's review of 5 November 2026.
> **Approved:** version 0.1 by the product owner Wijnand van den Heuvel on 4 November 2026; version 0.2 by the product owner on 6 November 2026 (through Cowork). Decisions at approval of 0.2: one manual entry, the drawn board, one tap per dart; no visit total; detection and editing before Done stay in the app; what the model saw goes through its own call and never through the game logic (option B, 6 November). Version 0.3 and 0.3.1 by the product owner on 6 November 2026 (through Cowork). Version 0.3.2 by the product owner on 13 November 2026 (through Cowork). Version 0.3.3 and 0.3.4 by the product owner on 21 November 2026 (through Cowork). Version 0.4.0 and 0.4.1 by the product owner on 21 November 2026 (through Cowork). Version 0.5.0 by the product owner on 23 November 2026 (through Cowork). Version 0.5.1 by the product owner on 23 November 2026 (through Cowork). Version 0.5.2 by the product owner on 23 November 2026 (through Cowork).

# Game On backend (X01 release 1): product requirements document

**Product:** Game On, the games layer of the Dartshopper app
**Part:** the backend that holds every X01 match for the native Dartshopper app, per the architect's API contract
**Product owner:** Wijnand van den Heuvel
**Upstream (pinned):**
- X01 engine `getsales-bv/x01-engine-cc` @ tag `v0.3.0` (rules version 2 for new matches): sessions, rules, corrections, classification, statistics, `BotPort`. In this repository it stays a git submodule, as does the dartbot; when the architect merges this repository into `game-on-backend`, both move to `src/gameplay/X01/` as local modules [Decision of the architect, 23 November 2026].
- Dartbot `getsales-bv/dartbot-cc` @ `f05fca6`: `createDartbotPort()` with the match performance controller.
- Contract `api/v1/openapi.yaml` 1.0.0 and `api/v1/autoscoring.openapi.yaml` 1.0.0, an unchanged copy from `getsales-bv/gameon-architecture` at commit `c2a84fc`. The contract is the source of every request and response shape and is never changed in this repository. The functional specifications in that repository (gameplay processing, GameOn API, gameplay activity and reporting) and the X01 game rules define the behaviour behind it. This document does not repeat the shapes.

**Markers:** [Decision] settled by the product owner. [Proposal] built as a proposal, open to the product owner.

## Problem

The backend of release 1 was built on its own contract instead of the architect's contract `api/v1`, and keeps the order of commands in the memory of one process. It cannot be deployed: on the hosting more than one instance can run, and the app developers need the contract that all clients share. The engine and the dartbot work and stay as they are.

## Goal and success

1. The native app plays a complete X01 match through `api/v1`: solo, against a local guest or against the dartbot; with the drawn board, with darts one at a time, with full score, or with the camera; with corrections, the checkout question and the bull-off. Every call and shape as in the contract.
2. The engine is the only authority. The backend computes no score, bust, checkout, leg, set or statistic of its own; it records the engine's outcomes and serves them.
3. Any instance can process any command. No match lives in the memory of a server; two instances never produce two scoring effects for one throw.
4. After a match, the app shows the result, the history, the player's statistics and the leaderboards, and a player can request an export of their data.

## Requirements

### Serving the contract

- **BE-01 Health and version.** The backend offers liveness and readiness checks for the hosting platform, outside `/api/v1`, and reports the backend, engine and dartbot versions there. They are not part of the client contract. Changed in version 0.5.0: no longer `GET /health` and `GET /openapi.yaml` in the client API.
- **BE-02 Contract conformance.** Every response of every implemented operation validates against `api/v1`; every request is validated against it before anything is accepted, and an invalid request answers as the contract prescribes (`INVALID_REQUEST`). Changed in version 0.5.0: the contract is `api/v1`.
- **BE-03 Errors.** Errors have the contract's `Error` shape and `ErrorCode` values. A request that is malformed or not allowed is answered at once; a gameplay action the rules reject becomes a recorded `REJECTED` outcome of that command (BE-31), not an HTTP error. Changed in version 0.5.0.
- **BE-42 Supported scope.** Release 1 supports X01 only, participant mode `INDIVIDUAL`, members `SELF`, `GUEST` and at most one `DARTBOT`, one to four competitors. A session with another game, teams or a `REMOTE` member is refused with `UNSUPPORTED_CAPABILITY` [Decision, 23 November 2026].

### Identity

- **BE-04 Who is playing.** Withdrawn in version 0.5.0: `api/v1` has no `/me` profile; the player is the user behind the token (BE-05).
- **BE-05 Token validation behind a port.** Every request carries a bearer token. How it is validated and mapped to a Dartshopper user is an adapter behind one interface. Release 1 ships the adapter against the Dartshopper login (BE-22) and a development adapter for local runs and tests. Changed in version 0.5.0.
- **BE-22 Token adapter against the Dartshopper login.** In release 1 [Decision, 23 November 2026]. How the token is checked, which value is the user ID and which test tokens staging gets: open with the Dartshopper tech lead (OP-5). Changed in version 0.5.0: no longer later.

### Catalogue

- **BE-06 Games.** `listGames` returns X01 only; `getGameDefinition` returns its configuration schema, participant modes, accepted input types, bot support and metrics, taken from the engine's catalogue, never typed in by hand. Changed in version 0.5.0.

### Sessions

- **BE-07 Create.** `createSession` creates a session in preparation (`PREPARING`) from the request, idempotent on the caller and the `Idempotency-Key`: a retry returns the same session; `resolveSessionCreation` resolves a lost answer. Creation does not start play. Changed in version 0.5.0.
- **BE-33 Lifecycle.** `submitSessionCommand` changes preparation and lifecycle: participants, play order, readiness, `START`, `LEAVE`, `ABORT`. Under autoscoring the order comes from the bull-off; under manual entry the player chooses the first player. Normal completion is the engine's outcome; the app cannot declare it.
- **BE-11 Reading a session.** `getSession` returns the current committed session: revision, rules version, competitors, status, phase, current turn, state and available actions. `listSessions` lists the sessions the caller may access. Changed in version 0.5.0.
- **BE-13 Access.** Only the participants' users can read or change a session; any other caller gets the contract's answer for no access. Changed in version 0.5.0.
- **BE-14 Session status.** `status` and `phase` follow the contract (`PREPARING`, `READY`, `ACTIVE`, `COMPLETED`, `TERMINATED`). Abandonment follows the engine's own period (48 hours, GO-SES-004); the backend uses no period of its own [Decision, 4 November 2026]. Changed in version 0.5.0.
- **BE-10 Rematch.** Withdrawn in version 0.5.0: not in `api/v1`; the app creates a new session.

### Commands and their outcome

- **BE-08 Commands.** Every state-changing request carries a `commandId` chosen by the app and a `baseRevision`. Changed in version 0.5.0: replaces the single write path with `expectedSeq`.
- **BE-31 Command identity and outcome.** The backend records a command's identity, payload fingerprint, original context and a fixed processing deadline at admission. A repeat with the same identity and payload returns the recorded receipt or outcome; a different payload under the same identity is refused (`IDENTITY_CONFLICT`). Each command ends in exactly one outcome: `ACCEPTED`, `REJECTED` or `EXPIRED`. The request waits up to 500 ms for that outcome: `200` with the outcome when it is there, otherwise `202` with the command identity and deadline. `getCommandStatus` returns the outcome or that it is still pending.
- **BE-32 Original context.** An input carries its `GameContext` (competitor, thrower, board, turn) and the revision it was based on. A late input is judged in its original turn and never moves to the turn that is current when it arrives (`STALE_CONTEXT`).
- **BE-24 Command order.** Commands of one game are processed one at a time, in admission order, by any instance; commands of different games run concurrently. Changed in version 0.5.0: no longer inside one process (architecture: SQS FIFO per game).

### Playing a match

- **BE-23 Manual input.** Under `MANUAL` the backend accepts `MANUAL_TURN` (the confirmed darts of one turn, in order), `BOARD_HIT` (one dart at a time) and `VISIT_SCORE` (BE-29), as `submitInput` [Decision, 23 November 2026]. The engine decides score, bust and finish; a manual turn is all or nothing. Changed in version 0.5.0.
- **BE-29 Full score.** A visit as a total is `VISIT_SCORE` in the X01 form of the contract: total, darts thrown, outcome, the opening dart under Double-in and Master-in, and checkout attempts; the engine refuses an impossible total or finish. The form of the first visit of a match (total or darts) holds for the whole match; the other form is rejected with `INVALID_GAME_INPUT` [Decision, 21 and 23 November 2026]. Statistics per dart stay empty for such visits. Changed in version 0.5.0.
- **BE-34 Camera.** Under `AUTOSCORING` the app binds a source of kind `CAMERA` (`bindSource`, `releaseSource`) and sends each dart as an observation (`submitObservation`) with its event identity and sequence. `DART_OBSERVED` becomes a dart; a revised or retracted detection replaces or removes the dart it names; `NO_NEW_DART` and `INSUFFICIENT_EVIDENCE` never score; a gap in the sequence is held until it is resolved (`SOURCE_SEQUENCE_GAP`). The ring is later [Decision, 23 November 2026].
- **BE-36 The checkout question.** When the engine cannot tell whether a dart was a checkout attempt or a setup dart, the session carries the requirement `CHECKOUT_INTENT` after the visit, without interrupting play; `INTENT_CONFIRMATION` answers it.
- **BE-35 Corrections.** `correctInput` replaces or voids one accepted input by its `inputId`; the engine recalculates under the session's rules version. A manually entered visit is replaced or removed as a whole.
- **BE-09 The bot.** A `DARTBOT` member plays through the dartbot behind the engine's `BotPort`, as a generated action in the same command path as human input. An accepted bot visit is recorded and never resampled after a restart. Changed in version 0.5.0: no `POST .../bot`.
- **BE-28 The bot's landing point.** A bot dart carries where it landed, in the contract's impact fields, next to its target, so the app can draw both. The bed stays the engine's; the point never scores. Changed in version 0.5.0: the contract's fields.
- **BE-30 Rules version 2.** A new session gets rules version 2 of the engine; the session's rules version never changes [Decision, 21 November 2026].
- **BE-27 A visit replaces an open provisional visit.** Withdrawn in version 0.5.0: replaced by per-dart observations (BE-34) and corrections (BE-35).
- **BE-25 Observations.** Withdrawn in version 0.5.0: training data and images go to a separate API outside gameplay [Decision of the architect, 23 November 2026]. The camera's figures that come with an observation (model version, calibration, confidence) are recorded with the dart's activity.
- **BE-26 Observation export.** Withdrawn in version 0.5.0: as BE-25.
- **BE-12 Route, statistics, log.** Withdrawn in version 0.5.0: not in `api/v1`. The checkout suggestion is the app's own table (decision of 23 October 2026); statistics come from results and reporting (BE-20, BE-38).

### Updates

- **BE-37 Updates.** `getSessionUpdates` serves snapshots, command outcomes and state changes per session with a cursor, as the contract and the GameOn API specification describe: an empty page keeps the cursor, an expired cursor asks for a new snapshot. Every instance serves the same feed.

### Keeping matches

- **BE-15 Storage.** Game state, command records, accepted history and publication records are stored in PostgreSQL, the authoritative store. Changed in version 0.5.0: no memory or file storage outside tests.
- **BE-16 Durability.** A session survives a restart of any instance and continues on any other instance. Changed in version 0.5.0.
- **BE-17 One effect per throw.** A state change commits only against the revision it read, and only while its command is pending; a competing commit or expiry wins once. A throw never scores twice, also when a command is delivered again. Changed in version 0.5.0.
- **BE-21 Database adapter.** Withdrawn in version 0.5.0: part of BE-15.

### Results and reporting (phase 2)

- **BE-38 Result and history.** `getGameResult` returns a completed session's result; `getGameHistory` the accepted history of a session; `getMyHistory` the caller's sessions. Each read says through which revision it is complete.
- **BE-20 Player statistics.** `getMyStatistics` returns the caller's statistics from the engine's facts, with numerators and denominators kept so averages are never averaged again; a correction replaces the original contribution. The figures are the ones the engine computes per match, summed over matches and filterable by period and input method: three-dart average, first-nine average, checkout percentage with attempts and successes, average darts per leg, highest score, highest finish, 180, 140+, 100+ and 60+, busts, T20 hits (camera only, otherwise empty), best and worst leg, and matches played and won. Every completed match counts: solo, against a guest or against the bot; a forfeited, abandoned or invalidated match does not [Decision, 23 November 2026]. Changed in version 0.5.0: in release 1. Changed in version 0.5.1: the figures and which matches count.
- **BE-43 Player profile.** Game On keeps each player's profile itself, keyed by the commercetools customer ID behind the token: the nickname the onboarding requires (at most 16 characters, the only name the backend shows), the level (beginner or pro, optional), the photo on the player card and the theme. The photo is stored as a file, never in the database. The profile sits next to the player's statistics in Game On, never in the webshop's systems [Decision, 23 November 2026]. The operations come from an extension of the contract by the architect (OP-7).
- **BE-39 Leaderboards.** `getLeaderboard` returns maintained rankings, never computed per request, for three rankable figures: three-dart average (a player appears from 10 legs in the period [Proposal]), highest finish and number of 180s; the app chooses the period. Only completed matches with autoscoring count, solo, against a guest or against the bot; guests themselves never appear. The name on a leaderboard is the player's nickname (OP-7) [Decision, 23 November 2026]. Changed in version 0.5.1.
- **BE-40 Exports.** `requestExport` and `getExport` produce an export of the caller's data asynchronously, with a fixed inclusion cutoff, written to object storage, with a download and its availability period [Decision, 23 November 2026]. Per match in the period: the configuration, the opponents (their nickname, or guest or bot), the result, and per visit the score with the darts where they were captured, with corrections applied. No invented darts for a full-score visit, no camera images, nothing of other players beyond their nickname; CSV or JSONL as the contract offers [Decision, 23 November 2026]. Changed in version 0.5.1: the content.
- **BE-41 Activity.** Every accepted action publishes its facts for reporting and archival, delivered without counting twice; reporting delays never block play.

### For the app team and for running

- **BE-18 Stub.** Withdrawn in version 0.5.0: until staging runs, the app developers can use a mock generated from `api/v1` and its examples [Decision, 23 November 2026].
- **BE-19 Running locally.** The local environment resembles the hosting: PostgreSQL and an SQS-compatible queue in containers next to the backend, started with one command; the README says how. The server runs on Node 22 LTS. Changed in version 0.5.0.

## Out of scope

The other fifteen games, teams, online play between devices (`REMOTE`), more than one bot, the Scolia ring, server-side dart recognition and the autoscoring API (`api/v1/autoscoring.openapi.yaml`), training data and images, live updates by push, migration of player data from the current Game On, and Helm charts and deployment (the architect).

## Open points

- OP-1 Abandonment period: closed on 4 November 2026; the engine's 48 hours apply (BE-14).
- OP-2 Connection required: closed on 4 November 2026.
- OP-3 Which figures `getMyStatistics` and the leaderboards return: closed on 23 November 2026 (BE-20, BE-39).
- OP-4 Base URLs per environment: with the architect.
- OP-5 The Dartshopper token (BE-22): token type, how it is checked, the user ID (the commercetools customer ID, to be confirmed) and test tokens for staging. Owner: Dartshopper tech lead. Blocks the token adapter only.
- OP-6 Where the engine and the dartbot live: closed on 23 November 2026 by the architect: in `game-on-backend` under `src/gameplay/X01/` as local modules, moved there by the architect when he merges this repository; this repository keeps them as submodules and does not move them.
- OP-7 The player profile (BE-43) needs operations that `api/v1` does not have: setting and reading the nickname, level and theme, and uploading the photo. They are new operations, nothing existing changes. Owner: the architect, in consultation with the product owner. Blocks BE-43 and the names on leaderboards (BE-39), not phase 1.
