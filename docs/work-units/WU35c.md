# WU35c: two fixes from the reviews of WU32b and WU35

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 24 November 2026
Order: 35c (after WU42)

## Outcome

The bot-recovery test no longer depends on games of other tests in the shared database, and two rejections of one game at the same moment can no longer collide on a publication record number.

## Scope

- `BE-09`: the WU32b tests of bot recovery act on their own games only. Recovery gets an optional filter of game ids used only by tests; in production it still covers every game.
- `BE-37`: the per-game sequence of publication records is taken under the session row lock (or with a retry on a unique violation), so two terminal outcomes of one game written at the same moment get consecutive numbers. Cause found by the WU35 review: two `NOT_FOUND` rejections at the same moment.

## Excluded

- Any other change to recovery or publishing.

## Acceptance

1. `BE-09` The bot-recovery tests pass 10 times in a row with other games left in the database by the other test files (the output kept).
2. `BE-37` Two rejections of one game written at the same moment through two pools get consecutive sequence numbers, and both records exist. Without the fix the test fails (shown by hand, the raw output kept).

## Tests

- `BE-09 bot recovery tests act on their own games only` (changed)
- `BE-37 two outcomes of one game at the same moment get consecutive publication numbers` (new, integration)

## Dependencies

- WU32b, WU35 (merged).

## Review size

Estimate, generous: code about 30 lines in 2 files; tests about 90 lines in 2 files; 20 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- None.
