# WU30b: BOARD_HIT and BOUNCE_OUT as single darts

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 30b (after WU32; not needed for the first delivery)

## Outcome

Next to a confirmed turn, the app can send one dart at a time. The visit stays open until three darts, a bust or a finish end it; the engine decides.

## Scope

- `BE-23`: `BOARD_HIT` and `BOUNCE_OUT` as single inputs in the `INPUT` handler: the dart goes to the engine as one dart of the open visit; the context and `turnId` stay the same until the visit ends. `dartsThrown` and `dartsRemaining` in `getSession` follow the open visit.
- `BE-23`, `BE-27`: a `MANUAL_TURN` sent while single darts of the same visit are open replaces them (the open darts are taken back first, as in WU30).
- `BE-29`: single darts are the darts form, like `MANUAL_TURN`.

## Excluded

- Camera and ring observations: WU34.

## Acceptance

1. `BE-23` Two `BOARD_HIT`s in the current context are each `ACCEPTED`; `getSession` shows 2 darts thrown and 1 remaining in the same turn. A third ends the visit and moves the turn on.
2. `BE-23` A `BOARD_HIT` that busts ends the visit at once; the next dart is `STALE_CONTEXT`.
3. `BE-27` After one `BOARD_HIT`, a `MANUAL_TURN` of three darts in the same context replaces it: the score counts the three darts only.
4. `BE-29` In a match that started with `VISIT_SCORE`, a `BOARD_HIT` is `REJECTED` with `INVALID_GAME_INPUT`.

## Tests

- `BE-23 single darts fill one visit until it ends` (new, integration)
- `BE-23 a single dart that busts ends the visit` (new, integration)
- `BE-27 a confirmed turn replaces open single darts of the same visit` (new, integration)
- `BE-29 single darts are refused in a full-score match` (new, integration)

## Dependencies

- WU30, WU31, WU32.

## Review size

Estimate, generous: code about 80 lines in 1 or 2 files; new tests about 200 lines in 1 integration file; 35 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- None.

Decision product owner, 23 November 2026: approved as proposed.
