# WU27c: the recovery order test reads its own queue and deletes what it reads

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026
Order: 27c (after WU29c; a test fix, no change to the code)

## Outcome

The test `BE-24 recovery sends a command whose send failed, in dispatch order` passes every time. It failed once during WU29b and then passed twice, so the automatic run of the units can stop on it without anything being wrong.

## Scope

- `BE-24`: the test in `test/integration/recovery.test.ts` gets a queue of its own (the helper `testQueue` of WU27, as the test for unusable messages already does) and deletes each message after it has read it. Cause: in a FIFO queue the second message of a game stays hidden while the first is in flight; the test reads without deleting, so after the 10-second visibility timeout the first message comes back before the second, and the order the test sees depends on timing.
- The test still proves the same: both commands of the game go out, first before second, each once.

## Excluded

- Any change to `src/`.

## Acceptance

1. `BE-24` The test passes 10 times in a row (`node --test --test-concurrency=1 test/integration/recovery.test.ts` in a loop, the output kept as evidence).
2. `BE-24` It still fails when recovery sends the commands in the wrong order (shown by hand: recovery's `ORDER BY dispatch_position` reversed for one run, the raw output kept, code restored).

## Tests

- `BE-24 recovery sends a command whose send failed, in dispatch order` (changed; pin: green on the base by nature, the behaviour exists since WU27b; red shown by hand as in acceptance 2)

## Dependencies

- WU27b (merged).

## Review size

Estimate, generous: code 0 lines; changed tests about 30 lines in 1 file; 10 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- None.

Decision product owner, 23 November 2026: approved as proposed.
