> **Version:** 0.6.0, 23 November 2026. **Status:** approved. Belongs to `docs/prd.md` version 0.5.2. Contract: `getsales-bv/gameon-architecture`, `api/v1/openapi.yaml` and `api/v1/autoscoring.openapi.yaml`, commit `c2a84fc`, copied unchanged to `api/v1/`. Version 0.6.0: the backend realises the architect's target for X01 release 1 instead of a single process with its own contract: services with their own data, PostgreSQL as the authoritative store, commands admitted durably and ordered per game through SQS FIFO, stateless workers, a shared update feed, and results and reporting (record in `docs/intake/2026-11-23-revision.md`). Version 0.5.1: the engine pinned at `v0.3.0` in the module tree; no design changed. Version 0.5.0: the full score as one engine `visit` command in `src/app/visit.ts` (BE-29), the engine at 0.3.0 with rules version 2 (BE-30). Version 0.4.3: the engine pinned at `v0.2.3` in the module tree; no design changed. Version 0.4.2: a visit replaces an open provisional visit after an undo (BE-27, in `src/app/visit.ts`), the bot's landing point through the dartbot's millimetre call and the engine at 0.2.3 (BE-28, in `src/app/bot.ts`). Version 0.4.1: the engine at 0.2.2 and the dartbot at `f05fca6`, observations for the bull-off, the observation export as a command next to the server (BE-26). Version 0.4: the modules and flows as built in WU4 to WU7 (a visit all or nothing, reads in `src/app/reads.ts`, the catalogue from the engine and the dartbot), the engine at 0.2.1, mixed visits, Node 22 LTS on the server, the local run's defaults. Earlier: works in the architect's review of 5 November 2026 (Alex Vernikov, call with the product owner): one backend with components, the protocol per visit, command context with `commandId` and `expectedSeq`, command processing behind a port, autoscoring observations as a separate flow next to the game logic. Version 0.2 (4 November) added the target architecture.
> **Approved:** version 0.2 by the product owner Wijnand van den Heuvel on 4 November 2026; version 0.3 by the product owner on 6 November 2026, on the architect's review of 5 November (through Cowork). Version 0.4 by the product owner on 6 November 2026 (through Cowork). Version 0.4.1 by the product owner on 13 November 2026 (through Cowork). Version 0.4.2 and 0.4.3 by the product owner on 21 November 2026 (through Cowork). Version 0.5.0 and 0.5.1 by the product owner on 21 November 2026 (through Cowork). Version 0.6.0 approved for building by the product owner on 23 November 2026 (through Cowork), on the architect's instruction of that day to bring the backend in line with gameon-architecture and the contract; A1, A2, A3 and A6 to A8 are built as proposed; the architect checks the whole at the merge into `game-on-backend`.

# Game On backend (X01 release 1): architecture

This architecture realises the architect's target architecture (`getsales-bv/gameon-architecture`, commit `c2a84fc`: `architecture.md`, the functional specifications, `infrastructure/`) for X01 release 1. Where this document is silent, the target applies. It never changes the contract in `api/v1/`.

## Basis and constraints

- `docs/prd.md` version 0.5.2: BE-01 to BE-43, of which BE-04, BE-10, BE-12, BE-18, BE-21, BE-25, BE-26 and BE-27 are withdrawn.
- Contract `api/v1/openapi.yaml` 1.0.0, frozen. `api/v1/autoscoring.openapi.yaml` is kept with it because the contract package is shared as one directory; release 1 implements none of its operations.
- The X01 engine (`v0.3.0`, rules version 2) and the dartbot (`f05fca6`) are used unchanged. In this repository they stay git submodules under `vendor/`; when the architect merges this repository into `game-on-backend`, they move to `src/gameplay/X01/` as local modules. They decide every score, bust, checkout, leg, set, statistic and bot throw.
- The infrastructure is the architect's (`getsales-bv/gameon-infra`, commit `92e02e0`): AWS EKS Auto Mode, RDS for PostgreSQL 17.11 with TLS required, one SQS FIFO queue for gameplay commands (`gameon-<environment>-commands.fifo`, visibility timeout 10 seconds, deduplication per message group, no automatic redrive), one private S3 bucket with the prefixes `archives/`, `exports/`, `media/` and `models/` (exports and media expire after 7 days), one Helm release per service with the service names `client-access`, `gameplay`, `scoring-integrations` and `results-reporting`, images in ECR tagged `SERVICE-COMMIT`. Helm charts and deployment are the architect's work, not this repository's.
- Existing structure: the current backend (`src/`) serves the withdrawn contract `api-spec/openapi.yaml` in one process with memory and file storage. It is replaced unit by unit (see Order of the units); the use-case logic that translates input into engine commands, the bot history and the catalogue are carried over.

## Application structure

Four services, as in the target, each a TypeScript entry point on Node 22 with Fastify for its HTTP interface and separate entry points for its workers. A service owns its data; another service uses its interface.

| Service | In release 1 | Execution roles |
| --- | --- | --- |
| Client access | Bearer token check (BE-05, BE-22), request validation against `api/v1` (BE-02), routing to the owning service, the shared update feed and polling (BE-37). | HTTP |
| Gameplay | Command admission (BE-31), session management and lifecycle (BE-07, BE-33), the X01 engine and the dartbot (BE-09), current state and accepted history (BE-11, BE-15 to BE-17), command outcomes, publication. | HTTP (admission, queries), command worker, publisher, dispatch recovery, scheduled expiry |
| Scoring integrations | Camera source binding and observation normalization only (BE-34). No provider connections, no backend inference. | HTTP |
| Results and reporting | Phase 2: result, history, statistics, leaderboards and exports (BE-20, BE-38 to BE-41), from published Gameplay facts. | HTTP, projection consumer, archive worker, export worker |

Inside Gameplay the existing layering stays: `app` holds the use cases and is pure (no I/O, clock or randomness of its own); ports carry storage, queue, clock, ids, identity and publication; adapters implement them. The engine is called only from Gameplay.

## Critical flows

**A gameplay input** (BE-23, BE-29, BE-31, BE-32, BE-24) follows the target's gameplay processing specification, normal flow steps 1 to 11:

1. The app sends `submitInput` with `commandId`, `baseRevision`, `GameContext` and the input.
2. Client access checks the token and the request against `api/v1` and routes the command to Gameplay admission.
3. Admission records, in one transaction: identity, payload fingerprint, original context, processing deadline, per-game dispatch position and the obligation to enqueue. A repeat returns the existing record or outcome.
4. Admission sends the command to SQS FIFO with `MessageGroupId = gameId` and `MessageDeduplicationId = commandId`, in dispatch order, and waits up to 500 ms for a terminal outcome: `200` with it, otherwise `202`.
5. A command worker receives it, returns an existing outcome for a known command, otherwise loads the committed session and its revision.
6. The worker checks access, source authority and the original context, and translates the input into engine commands: `MANUAL_TURN` and `BOARD_HIT` dart by dart, `VISIT_SCORE` as the engine's `visit` command, `INTENT_CONFIRMATION` as the engine's classification answer. The first visit's form fixes the match's form (BE-29).
7. The engine returns the next state or a rejection.
8. One transaction checks the revision and the pending status and writes the next state and revision, the accepted input, the outcome and the publication record. A competing commit or expiry makes this attempt change nothing.
9. The worker deletes the message after the outcome is durable.
10. The publisher delivers the outcome and state change to the Client access feed and the activity to Results and reporting, each with its own durable progress.
11. The app has its outcome from the response, `getCommandStatus` or `getSessionUpdates`.

**The bot** (BE-09, BE-28): when the engine says a `DARTBOT` member is due after a commit, Gameplay records a generated command for the bot's visit in the same transaction and enqueues it on the same game group. Its worker asks the dartbot through `BotPort`, with the bot's earlier visits of the match as history, records the throws and their landing points, and commits like any input. A restart finds the recorded throws and never samples again.

**A camera dart** (BE-34): the app binds a `CAMERA` source, then sends each observation to Scoring integrations, which validates and normalizes it and passes it to Gameplay admission with its source identity, event identity and sequence. Gameplay rejects a duplicate event and holds a later event after a gap until the missing one arrives or is resolved.

**A correction** (BE-35): `correctInput` is admitted like an input. The worker rebuilds the session from the accepted history with the replaced or voided input, under the session's rules version and with the recorded bot throws, and commits the result with a reference to the original.

**Updates** (BE-37): Client access appends each publication to its feed once (duplicates return the existing entry) and serves pages per session from a cursor. A first request captures a cursor before it reads the snapshot through Gameplay.

**Results and reporting** (phase 2): the projection consumer applies published facts to its read models and records the event identities it applied, so a retry never counts twice; a correction replaces the original contribution. The archive worker writes detailed activity to S3. An export job fixes its cutoff, writes its file to S3 and reports its status.

## Data and interfaces

- **PostgreSQL**, one database with a schema and a database role per service, as the target allows (`infrastructure/architecture.md`). Each service runs its own migrations.
  - `gameplay`: sessions (configuration, rules version, revision, the engine's session record), command admission records and outcomes, accepted inputs and generated values (bot throws), source associations and event identities, publication records with progress per destination.
  - `access`: the update feed (per-game order, event identity, cursor), creation records for `Idempotency-Key`.
  - `reporting`: game summaries, player aggregates with numerators and denominators, leaderboard entries, applied event identities, archive and export progress.
- **SQS FIFO**: one command queue for Gameplay, message group per game. Reporting does not share it.
- **S3**: archived activity under `archives/` and export files under `exports/` (Results and reporting). Player photos (PRD BE-43) cannot go under `media/`, which expires after 7 days: they need a prefix without expiry, a change in the infrastructure (open point A7).
- **Between services** [Proposal, open point A1]: internal HTTP interfaces, not reachable from outside the cluster. Client access calls Gameplay admission and queries and Scoring integrations; the Gameplay publisher pushes to Client access and Results and reporting and records progress per destination.
- **The engine** is a library inside Gameplay. The backend stores the engine's session record as the engine gives it and adds the backend fields (revision, owner, status) next to it. The catalogue (`listGames`, `getGameDefinition`) is built from the engine's own catalogue.

## Access and security

- Client access validates the bearer token through the `Identity` port. The Dartshopper adapter (BE-22) depends on OP-5 of the PRD; the development adapter accepts a configured test token and is never enabled in production.
- A session's participants are users; every read and command checks that the caller is one (BE-13).
- Each service has its own database role. Secrets come from the environment, delivered by the platform (External Secrets); none are in the repository.

## Runtime and delivery

- Node 22 LTS, TypeScript, ES modules. Packages as the target recommends: `fastify`, `pino`, `ajv` (`Ajv2020`), `pg`, `@aws-sdk/client-sqs`, `@aws-sdk/client-s3` with the presigner, OpenTelemetry later.
- Local: `docker compose` starts PostgreSQL 17 and an AWS emulator for SQS FIFO and S3 next to the services, with one command (BE-19), set up like the infrastructure: one FIFO queue with a 10-second visibility timeout and deduplication per message group, one bucket with the four prefixes. [Proposal, open point A2: LocalStack for SQS FIFO and S3 in one container.]
- Each service is configured by environment variables only, which the platform fills from the section with the service's name in the runtime secret. The repository builds one container image per service, tagged `SERVICE-COMMIT`, with an entry point per execution role (decided by the infrastructure); Helm charts and deployment are the architect's.
- The infrastructure creates no database roles or schemas. This repository supplies the initializer that creates each service's schema and database role and the values for the runtime secret, run once per environment with the administrator's access; it never gives the administrator secret to a service.
- Staging starts with one workload for the backend API (one replica, 256 MiB memory requested, 512 MiB limit); Scoring integrations and Results and reporting are deployed when their features arrive. The services must run within that budget.
- Liveness and readiness per process, outside `/api/v1` (BE-01).

## Repository layout

```
api/v1/                     the architect's contract, unchanged (protected)
src/access/                 Client access: HTTP, identity, feed
src/gameplay/               Gameplay: admission, worker, publisher, app (use cases)
vendor/x01-engine, vendor/dartbot   the engine and the dartbot as submodules (in game-on-backend: src/gameplay/X01/)
src/scoring/                Scoring integrations: camera sources and observations
src/reporting/              Results and reporting (phase 2)
src/shared/                 contract validation, errors, ports, logging
migrations/<service>/       SQL migrations per service
docker-compose.yml          local PostgreSQL and AWS emulator
test/                       unit tests per service and integration tests against docker compose
```

The Gameplay code reaches the engine and the dartbot through one module of its own (an engine adapter), so the architect's move to `src/gameplay/X01/` changes import paths in one place only (decision of the architect, 23 November 2026, A4). The old `api-spec/`, the stub, the file and memory storage as runtime adapters, and the observation endpoints are removed by the units that replace them.

## Verification

- `npm run verify` = typecheck, unit tests, integration tests against the local `docker compose`, contract conformance and build. Docker must run for the integration tests.
- Contract conformance: every implemented operation is tested with `ajv` against `api/v1` for its requests and responses (BE-02), including the error codes.
- Integration tests run two instances of the Gameplay worker against one queue and one database, and show that a game's commands are processed in order and that a redelivered command never scores twice (BE-16, BE-17, BE-24).
- Test names start with the requirement ID, as before.

## Order of the units

Phase 1, gameplay:

1. Local environment, contract package and conformance harness, `listGames` and `getGameDefinition` (BE-02, BE-06, BE-19, BE-01).
2. PostgreSQL storage for Gameplay: sessions with revision, admission records, migrations (BE-15, BE-16, BE-31 part).
3. Command queue on SQS FIFO, worker, the 500 ms wait, `getCommandStatus` (BE-24, BE-31).
4. Session creation and lifecycle with `DARTBOT`, `GUEST` and `SELF` (BE-07, BE-33, BE-42, BE-11, BE-13, BE-14).
5. Manual input: `MANUAL_TURN`, `BOARD_HIT`, `VISIT_SCORE`, the form rule (BE-23, BE-29, BE-32, BE-30).
6. The bot as a generated command (BE-09, BE-28).
7. The checkout question and corrections (BE-36, BE-35).
8. Camera sources and observations (BE-34).
9. Publisher and update feed (BE-37, BE-41 part).
10. Identity: the Dartshopper adapter (BE-05, BE-22), when OP-5 is answered.

Phase 2, results and reporting: projection consumer and result and history (BE-38), player statistics (BE-20), leaderboards (BE-39), archive and exports (BE-40, BE-41).

Each step is one or more units within the size limits; the units say which.

**Hand-over.** When the units are merged, every change is pushed to `game-on-backend-W` and work in this repository stops. The architect merges it into `game-on-backend` and does the final check against what Game On needs (instruction of the architect, 23 November 2026). Who becomes code owner after that is still to be agreed.

## Decisions and trade-offs

- The target's four services, not one process: required for more than one instance and for the architect's Helm releases. Cost: more moving parts locally, covered by `docker compose`.
- The engine's session record stored as one document per session, with the revision next to it: the engine rebuilds and corrects from it, and the revision check is one condition. Alternative: tables per dart; rejected, it would duplicate the engine's model.
- The bot through the same command path: one ordering and one deduplication for human and bot input, as the target requires.
- Reporting from published facts, never from Gameplay's tables: the target's data ownership, and play never waits for reporting.

## Risks and open decisions

- A1 Transport between services: internal HTTP as proposed, or another mechanism the platform prefers. Owner: architect.
- A2 Local AWS emulation: LocalStack, or ElasticMQ and MinIO. The PostgreSQL version follows the infrastructure (17). Owner: architect.
- A3 The processing deadline per command. The visibility timeout is 10 seconds in the infrastructure. Owner: architect.
- A4 Closed on 23 November 2026 by the architect: in `game-on-backend` the engine and the dartbot live under `src/gameplay/X01/` as local modules; the architect moves them when he merges this repository.
- A5 Closed by the infrastructure: one image per service, tagged `SERVICE-COMMIT`.
- A7 A place for player photos in S3 that does not expire, with write access for the services (PRD BE-43). Owner: architect.
- A8 Who runs the database initializer per environment, and when. Owner: architect.
- A6 The TypeScript rules being agreed by the architect and the Dartshopper developer (getsales-ts-development: Prettier, ESLint, `@/` imports): applied when agreed, in its own commit. Owner: architect.
- Risk: phase 1 is about ten steps before the app can play on staging. Mitigation: the app developers use a mock from `api/v1` meanwhile (PRD, BE-18).
