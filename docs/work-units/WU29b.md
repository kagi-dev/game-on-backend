# WU29b: a session in play, completed or ended, in the contract's Session shape

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 29b (after WU29)

## Outcome

`sessionView` shows a session in every status, not only in preparation: who is to throw with the full `GameContext`, the X01 state per competitor, the actions available now, and the end of a match. A session left alone for 48 hours shows as ended, as the engine says.

## Scope

- `BE-11`, `BE-14`: `sessionView` in `src/gameplay/sessions.ts` reads the engine record at the time it is asked (the clock as a parameter):
  - Engine `open` with a bull-off still to do: status `ACTIVE`, phase `BULL_OFF`, `currentTurn` null, and `state` the X01 state at the start: leg 1, set 1, every competitor at the start score with nothing won, leg and set starter null (the contract requires a state for an `ACTIVE` session).
  - Engine `open` in play: status `ACTIVE`, phase `PLAY`. `currentTurn`: the context of the competitor to throw (`competitorId`, `throwerId` its member, `boardId`, `turnId`), `dartsThrown` and `dartsRemaining` of the visit in progress. `state`: the contract's `X01State` from the engine (leg and set number, the leg and set starter, per competitor `remaining`, `opened`, `legsWon`, `setsWon`). `availableActions`: `SUBMIT_INPUT`, `LEAVE`, `ABORT`.
  - Engine `completed`: status `COMPLETED`, phase `COMPLETE`, `currentTurn` null, the final `state`, no actions.
  - Engine `abandoned` (48 hours, GO-SES-004) or `discarded`, and a stored `TERMINATED`: status `TERMINATED`, phase `COMPLETE`, `currentTurn` null, the last `state` or null, no actions.
- `boardId` and `turnId`: one board per session in release 1, `board-1`; `turnId` from set, leg and visit number (`s1-l2-v7`), so it stays the same for the whole visit and changes with the next.
- `requiredInformation` stays empty here; WU31 and WU33 fill it.
- `BE-33`: in `PREPARING`, `availableActions` holds `START` once every competitor is ready and, under manual input, a first thrower is set (decision of the product owner after WU29: the app enables its start button from this list).

## Excluded

- `CORRECT_INPUT` in the available actions: WU33, when corrections exist.
- The routes on `/api/v1`: WU29c.

## Acceptance

1. `BE-11` After `START` of a manual game of a `SELF` against a `DARTBOT`, the view validates against the contract's `Session`: `ACTIVE`, `PLAY`, `currentTurn` with the starter's competitor and member id, `board-1`, a `turnId`, 0 darts thrown and 3 remaining, and `state` with 501 remaining for both, `opened` true under straight in, leg 1 and set 1.
2. `BE-11` After a visit committed through the engine (in the test, directly on the engine record), the `turnId` and the competitor change and the thrower's `remaining` drops by the score.
3. `BE-14` A completed match shows `COMPLETED` and `COMPLETE` with the final state and no actions; a session 48 hours after its last entry shows `TERMINATED` with the clock set 48 hours and one minute later; an aborted one shows `TERMINATED`.
4. `BE-11` Under autoscoring with two competitors, after `START` the view shows phase `BULL_OFF`, `currentTurn` null, and the X01 state at the start with leg and set starter null. Every view in this unit validates against `Session`.
5. `BE-33` In preparation under manual input, `START` is not in `availableActions` until `SET_FIRST_THROWER`; after it, `START` is there. Under autoscoring it is there from creation, because every competitor is ready.

## Tests

- `BE-11 a session in play shows the turn, the context and the X01 state` (new)
- `BE-11 the turn and the remaining score follow a committed visit` (new)
- `BE-14 a completed, an abandoned and an aborted session show their end` (new)
- `BE-11 a session under autoscoring starts in the bull-off` (new)
- `BE-33 START appears in the available actions once the session can start` (new)

## Dependencies

- WU29: `START`, `ABORT` and the engine record.

## Review size

Estimate, generous: code about 130 lines in 2 files (`src/gameplay/sessions.ts` about 120 changed, `src/gameplay/engine.ts` about 5); new tests about 220 lines in 1 file; 40 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- `boardId` is `board-1` for every session in release 1 (one board per game); `turnId` is made from set, leg and visit number.
- An abandoned session shows as `TERMINATED`, derived when it is read, as the engine does; nothing is written.

Decision product owner, 23 November 2026: approved as proposed: `board-1` and a `turnId` from set, leg and visit number; an abandoned session shows as `TERMINATED` when read.

Correction 23 November 2026, approved by the product owner: acceptance 4 followed the contract wrongly (an `ACTIVE` session always has a state); `START` in the available actions added (acceptance 5). The builder's choice in WU29 to refuse `SET_FIRST_THROWER` under autoscoring is approved: there the bull-off decides.
