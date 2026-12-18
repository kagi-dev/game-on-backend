# WU27b: Gameplay's internal admission with the 500 ms wait, the internal status query and recovery

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 27b (after WU27; the internal interface that the routes of WU28 to WU34 call)

## Outcome

Gameplay has one internal entry for every command: it records the command, sends it to the queue and waits up to 500 ms for the outcome. The caller gets `200` with the outcome when it is there, otherwise `202` with the pending command. An internal status query returns where a command stands. A send that failed is sent again without a new request, an overdue command is resolved even when its message never arrived, and a message the worker cannot use no longer blocks its game.

## Scope

- `BE-31`, `BE-08`: Gameplay route `POST /internal/sessions/:gameId/commands` with the command id, kind, payload, `baseRevision` and context. A body without these answers 400 `INVALID_REQUEST`. It calls `admit(db, command, deadlineMs)` of WU26:
  - `conflict`: 409 with code `IDENTITY_CONFLICT`. `not-found`: 404 with code `NOT_FOUND`.
  - `admitted` or `repeat` of a pending command with admission `RECORDED`: `dispatch` of WU27 for the game. A failed send is logged and the command stays `RECORDED`; the request goes on to the wait.
  - The wait: the route reads the command's status every 25 ms until it has an outcome, for at most 500 ms and never past the processing deadline. With an outcome: 200 with the contract's `TerminalCommand`. Without: 202 with the contract's `PendingCommand`.
- `BE-31`: Gameplay route `GET /internal/sessions/:gameId/commands/:commandId`: the command's status in the contract's `CommandStatus` shape. A pending command whose deadline has passed is expired first, through `expire` of WU26, so the answer is `EXPIRED`. An unknown command answers 404 with code `COMMAND_UNKNOWN`.
- `BE-24`, `BE-31`: `src/gameplay/recovery.ts`, run by the worker process every 2 seconds: it dispatches each game with a command that has been `RECORDED` for more than one second, and expires each pending command whose deadline has passed. A failure in one game does not stop the others.
- `BE-31`: the worker of WU27 no longer leaves a message it cannot use: a body that cannot be read is logged and deleted; a command whose session is missing is rejected with code `NOT_FOUND` and its message deleted.
- `buildServer` of Gameplay receives the database pool and the send function from its entry point, so a test can give it a send that fails.

## Excluded

- Any route under `/api/v1` that calls this entry: WU28 to WU34. `getCommandStatus` on `/api/v1`: WU29.
- The handlers that decide the outcome of a command: WU28 to WU33.
- A dead-letter queue in the infrastructure: the architect's (see Open decisions).

## Acceptance

1. `BE-31` With a worker and a handler that answers at once, `POST /internal/sessions/:gameId/commands` answers 200 within 500 ms with `ACCEPTED`, valid against the contract's `TerminalCommand`. With a handler that takes one second, it answers 202 after about 500 ms with `PENDING`, valid against `PendingCommand`, and the internal status query later answers `ACCEPTED`.
2. `BE-31` Sending the same command again answers the same status and creates no second message; the same command id with another payload answers 409 `IDENTITY_CONFLICT`; a command for an unknown game answers 404 `NOT_FOUND`; a body without a command id answers 400 `INVALID_REQUEST`. Every error validates against the contract's `Error`.
3. `BE-31` The wait never runs past the processing deadline: with `COMMAND_DEADLINE_MS` at 200, a command without a worker answers 202 within 300 ms.
4. `BE-31` The internal status query answers `PENDING` for a pending command, `EXPIRED` for a pending command whose deadline has passed (the session unchanged), and 404 `COMMAND_UNKNOWN` for an unknown one.
5. `BE-24` When the send at admission fails, the request answers 202 and the command stays `RECORDED`. Recovery sends it within a few seconds, and a later command of the same game goes out after it, in dispatch order.
6. `BE-31` Recovery expires a pending command whose deadline has passed and whose message never arrived.
7. `BE-31` A message whose body cannot be read is deleted, and the next message of the same game is still handled. A command whose session is missing ends `REJECTED` with `NOT_FOUND`, and its message is deleted.

## Tests

- `BE-31 admission answers 200 with the outcome within 500 ms, otherwise 202 pending` (new, integration)
- `BE-31 admission answers a repeat, an identity conflict, an unknown game and a malformed body as the contract says` (new, integration)
- `BE-31 the wait stops at the processing deadline` (new, integration)
- `BE-31 the internal status query answers pending, expired and unknown` (new, integration)
- `BE-24 recovery sends a command whose send failed, in dispatch order` (new, integration)
- `BE-31 recovery expires an overdue command whose message never arrived` (new, integration)
- `BE-31 a message the worker cannot use is deleted and does not block its game` (new, integration)

## Dependencies

- WU27 (merged): `dispatch`, `sqsSend`, `startWorker` and the worker entry point.
- WU26 (merged): `admit(db, command, deadlineMs)`, `expire`, `commandStatus`.

## Review size

Estimate, generous: code about 200 lines in 5 files (`src/gameplay/server.ts` about 80 changed, `src/gameplay/recovery.ts` about 50, `src/gameplay/worker.ts` about 15 changed, `src/gameplay/worker-main.ts` about 10 changed, a wait function next to `outcome.ts` about 25, the Gameplay entry point about 15); new tests about 290 lines in 3 files (2 integration files and changes to the queue helper); changes to existing tests about 20 lines in 1 or 2 files (where `buildServer` of Gameplay is called, found with grep); 55 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. If the code passes 300 lines, recovery moves to its own unit.

## Open decisions

- The wait: proposed that the route reads the status from PostgreSQL every 25 ms, at most 20 reads per request. It works across instances without anything extra. PostgreSQL's LISTEN and NOTIFY would answer faster, at the cost of a held connection per waiting request.
- Recovery: proposed every 2 seconds in the worker process, for commands `RECORDED` for more than one second, so it never races a send that is still in progress.
- Messages the worker cannot use: proposed to log and delete them. The infrastructure has no dead-letter queue (no redrive), so such a message would otherwise come back for ever and, in a FIFO queue, hold up every later command of its game. Point for the architect: a dead-letter queue would keep these messages for inspection.

Decision product owner, 23 November 2026: approved as proposed: the wait reads PostgreSQL every 25 ms, recovery every 2 seconds for commands `RECORDED` for more than one second, and messages the worker cannot use are logged and deleted (the dead-letter queue is a point for the architect).
