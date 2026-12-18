# WU9: Contract conformance

Spec version: PRD 0.3 (6 November 2026), architecture 0.4 (6 November 2026) · spec hash f18d79d1d646
Status: approved by product owner on 6 November 2026 · merged 6 November 2026 (PR #10)
Order: 9 (after WU8)

## Outcome

Every request body is checked against the contract before anything is applied, and every response of every call is checked against the contract in the tests. A call that drifts from `api-spec/openapi.yaml` fails `verify`. The contract is the single source; nothing about the shapes is typed in twice.

## Scope

- `BE-02`, request side: `src/http/validate.ts` is a small checker for the subset of JSON Schema the contract uses: `type` (including `'null'`), `required`, `properties`, `additionalProperties: false`, `enum`, `const`, `oneOf`, `anyOf`, `allOf`, `items`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum`, `maximum`, `format` (accepted, not checked), and `$ref` inside `#/components/schemas`. No runtime dependency: the schemas come from `src/http/contract-schemas.json`, generated from the contract by `scripts/extract-schemas.mjs` (a development dependency reads the YAML), which holds `components.schemas` and, per operation, the request body schema and the response schema per status. A test asserts the generated file equals a fresh extraction, so a changed contract without regeneration fails `verify`.
- The router validates every request body against the operation's request schema before the handler runs; a failure answers 400 `invalidRequest` with a message naming the first failing path (`darts[1].bed`). The checks the handlers do by hand today (commandId length, `isVisit`, the `PATCH /me` fields, the observation batch) stay as the second line, so no behaviour changes for valid bodies.
- `BE-02`, response side: `test/api.ts` validates every answer of every call made through the test helper against the response schema of that operation and status, and fails the test on a mismatch. `test/contract.test.ts` calls every operation of the contract at least once in both modes where it applies (real and stub), so an operation without a test fails: the test lists the `operationId`s of the contract and asserts each was hit.
- `BE-03`: the full error table of the architecture is covered by tests in `test/errors.test.ts`: invalid JSON 400, a body that fails the schema 400, an engine rejection 400 with the engine's code and an unchanged session, no token 401, another owner 404, an unknown path 404 `notFound` (also with a malformed escape in the path, which answers 500 today: WU1 backlog), stale `expectedSeq` 409, a throwing handler 500 without the error text.

## Excluded

- Behaviour changes to the calls (WU9b).
- Validation of the stub's recordings against the contract beyond what the response validation in the tests does.

## Acceptance

1. `BE-02` Given `scripts/extract-schemas.mjs` run on the contract, then `src/http/contract-schemas.json` equals its output, and a test fails when the file is stale.
2. `BE-02` Given `POST /sessions/{id}/commands` with a body whose `command.darts[1].bed` is `X20`, then the status is 400 `invalidRequest`, the message names `darts[1].bed`, and the session is unchanged.
3. `BE-02` Given `PATCH /me` with `{ preferredBotLevel: 'nine' }`, then 400 `invalidRequest` from the schema, before the handler's own check.
4. `BE-02` Given every call the existing tests make, then each response validates against the contract (the helper fails the test otherwise); the validator rejects a response in which a required field is missing (proved with a deliberately broken sample).
5. `BE-02` Given the list of `operationId`s in the contract, then `test/contract.test.ts` hits each of them at least once, real mode and stub mode where the stub serves it, and fails for one that was not hit.
6. `BE-03` Given each row of the error table, then the matching test exists and passes, including an unknown path and a path with a malformed escape (404 `notFound`).

## Tests

- `BE-02 the extracted schemas are current` (new)
- `BE-02 a request body that fails the contract answers 400 invalidRequest with the failing path` (new)
- `BE-02 PATCH /me with a wrong type is refused by the schema` (new)
- `BE-02 every response validates against the contract` (new; the helper plus a broken-sample test)
- `BE-02 every operation of the contract is exercised` (new)
- `BE-03 the error table` (new: one test per row, in `test/errors.test.ts`; the existing rows stay (changed))
- `test/api.ts`: response validation in the helper (changed)

## Dependencies

- WU8 merged.
- A development dependency that parses YAML (`yaml`), in `devDependencies` only.

## Review size

Code 180 lines in 4 files (`src/http/validate.ts` 120, `src/http/router.ts` 20 changed, `scripts/extract-schemas.mjs` 35, `src/http/contract-schemas.json` generated, not counted: add to `uitgesloten` in `.build/config.json`); new tests 170 lines in 2 files (`test/contract.test.ts`, `test/validate.test.ts`); changes to existing tests 60 lines in 2 files (`test/api.ts`, `test/errors.test.ts`). 60 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- The generated `contract-schemas.json` is committed (so the server runs without a YAML parser) and guarded by a test. Decided by the product owner on 6 November 2026: yes; the alternative, parsing the YAML at startup, needs a runtime dependency the architecture rules out.
- The validator is hand-written for the subset the contract uses, about 120 lines. Decided by the product owner on 6 November 2026: yes; a `$ref` to anything outside `#/components/schemas`, or a keyword outside the subset, makes the extraction fail loudly so the subset grows on purpose.

Decision product owner, 6 November 2026: approved; the extracted schemas are committed and guarded by a test, the validator is hand-written for the contract's subset.

## Notes after the merge

- Two review rounds (round 1: the stub tests also go through the response check; round 2 approved). Code 180 lines in 7 files, tests 191 lines in 7 files. `src/http/contract-schemas.json` is generated and excluded from the size count.
- PO decisions 6 Nov, taken during the build: the catalogue offers only the input methods of release 1 (`manualPerVisit` filtered out: no visit totals); the `observation()` helper moved to contract 1.1.2 ahead of WU10; the token is checked before the schema (401 whatever the body); `getMyStatistics` (BE-20) is the one named exception in the every-operation test, to be removed when BE-20 is built; `pattern` joined the validator's subset.
- Contract 1.1.3-draft: `LogEntry.command` now references `EngineCommand` (the engine's own command set; required `type` with the engine's names, other fields as the engine gives them), a correction of the contract: the backend passes the engine's entries through unchanged. The PRD header still names 1.1.2; next spec version. The app team reads these entries and never sends them.
- For WU9b: the offered input methods are typed in `src/app/catalogue.ts` (`OFFERED`); derive them from the contract's `InputMethod` enum in `contract-schemas.json` instead, so nothing is typed by hand (BE-06).
- Known weak spots, accepted: the every-operation test does not check that each call succeeded (a silent 400 would pass); the error table is one test, so an early failing row hides the later ones.
- Fixed on the way: a malformed escape in the path answers 404 instead of 500 (WU1 backlog).
