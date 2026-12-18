# WU33b: the checkout question after a visit, answered with INTENT_CONFIRMATION

Spec version: PRD 0.5.2 (23 November 2026), architecture 0.6.0 (23 November 2026), contract 1.0.0 · spec hash c265987435ee
Status: approved by product owner on 23 November 2026 (block approved in chat: "write the rest of the units and continue")
Order: 33b (after WU33)

## Outcome

When the engine cannot tell whether a dart was a checkout attempt or a setup dart, the session asks for it after the visit, without stopping play. The app answers with `INTENT_CONFIRMATION` whenever it suits the player.

## Scope

- `BE-36`: when the engine reports that a visit needs confirmation, the view's `requiredInformation` holds `CHECKOUT_INTENT` with the `inputIds` of the darts in question and `blocking` false; play goes on.
- `BE-36`: `INTENT_CONFIRMATION` in the `INPUT` handler (`inputId`, `intent` `CHECKOUT_ATTEMPT` or `SETUP`) as the engine's own classification answer. It counts no dart and does not need the current turn's context. An `inputId` that has no open question is `REJECTED` with `INVALID_REQUEST`. After the answer the requirement is gone.

## Excluded

- The per-leg question how many darts went at a double (`CHECKOUT_ATTEMPTS`) in a full-score match: the contract has no answer operation that fits; a point for the product owner and the architect.

## Acceptance

1. `BE-36` After a visit the engine marks for confirmation (as in the engine's own tests for a dart whose intent it cannot tell), `getSession` shows `CHECKOUT_INTENT` with that dart's `inputId`, `blocking` false, and the next player can throw.
2. `BE-36` `INTENT_CONFIRMATION` with `CHECKOUT_ATTEMPT` for that `inputId` is `ACCEPTED`; the requirement is gone and the statistic follows the answer.
3. `BE-36` `INTENT_CONFIRMATION` for an `inputId` without an open question is `REJECTED` with `INVALID_REQUEST`. Every answer validates against the contract.

## Tests

- `BE-36 a visit the engine cannot classify asks the checkout question without stopping play` (new, integration)
- `BE-36 INTENT_CONFIRMATION answers the question` (new, integration)
- `BE-36 a confirmation without an open question is refused` (new, integration)

## Dependencies

- WU33.

## Review size

Estimate, generous: code about 90 lines in 2 files; new tests about 200 lines in 1 integration file; 35 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total.

## Open decisions

- `CHECKOUT_ATTEMPTS` (the per-leg question in a full-score match) stays out until the product owner and the architect agree how the app answers it.
