# WU1: Walking skeleton

Spec version: PRD 0.1 (4 November 2026), architecture 0.2 (4 November 2026) · spec hash 82942fd29477
Status: approved by product owner on 4 November 2026
Order: 1

## Outcome

The repo builds and verifies. A server starts on a local port, answers `GET /health` with the versions and serves the contract at `GET /openapi.yaml`; every other path answers with the contract's error shape. Nothing of the match API exists yet.

## Scope

- `BE-01`: `GET /health` answers 200 `{ version, engineVersion, dartbotVersion }`, read from `package.json`, the engine's `ENGINE_VERSION` and `vendor/dartbot/package.json`. `GET /openapi.yaml` answers 200 with `Content-Type: application/yaml` and the file in `api-spec/` byte for byte.
- `BE-03`: an unknown path answers 404 `{ code: 'notFound', message }`; a body that is not JSON on a POST answers 400 `{ code: 'invalidRequest', message }`; an unexpected error answers 500 `{ code: 'internal', message: 'Internal error' }` with the error on stderr and nothing of it in the body.
- Public API: `createApp(config): { handle(req, res) }` in `src/http/router.ts`, with a route table `{ method, pattern, handler }` and path parameters; `AppError(status, code, message)` in `src/http/errors.ts`; `startServer(config): Promise<{ port, close() }>` in `src/server.ts`, where `src/server.ts` is the only file that reads `process.env` (`PORT`, `GAMEON_MODE`).
- `scripts/smoke.mjs`: starts the built server (`dist/src/server.js`) on port 0, calls `/health` and `/openapi.yaml`, checks both, stops it, exit 1 on any failure.
- The two submodules in `vendor/` (added by the product owner before the build, see Dependencies) and `npm run verify` green.

## Excluded

- Any `/sessions`, `/me` or `/games` call: WU2 (stub) and WU3 onward.
- Request validation against the contract: WU8. Only "is it JSON" is checked here.
- Logging beyond stderr for errors: not in release 1.

## Acceptance

1. `BE-01` Given the server runs, when `GET /health` is called, then the status is 200 and the body has `version` equal to `package.json`, `engineVersion` equal to the engine's `ENGINE_VERSION` and `dartbotVersion` equal to the dartbot's `package.json` version.
2. `BE-01` Given the server runs, when `GET /openapi.yaml` is called, then the status is 200, the content type is `application/yaml` and the body equals `api-spec/openapi.yaml`.
3. `BE-03` Given the server runs, when `GET /nothing` is called, then the status is 404 and the body is `{ code: 'notFound', message }` with a non-empty message.
4. `BE-03` Given the server runs, when `POST /health` is called with the body `{not json`, then the status is 400 and `code` is `invalidRequest`.
5. `BE-03` Given a route handler throws a plain `Error('boom')`, when it is called, then the status is 500, the body is `{ code: 'internal', message: 'Internal error' }` and the body does not contain `boom`.
6. `BE-01` `npm run verify` passes, including the smoke test against `dist/`.

## Tests

- `BE-01 GET /health answers the three versions` (new)
- `BE-01 GET /openapi.yaml serves the contract file byte for byte` (new)
- `BE-03 unknown path answers 404 notFound` (new)
- `BE-03 a POST with a body that is not JSON answers 400 invalidRequest` (new)
- `BE-03 a throwing handler answers 500 internal without the error text` (new)
- `BE-01 route table matches method and path parameters` (new)

## Dependencies

- The product owner adds the submodules before the build, in Terminal, from the repo root: `git submodule add https://github.com/wijnandvandenheuvel-evolve/x01-engine-cc vendor/x01-engine`, then `git -C vendor/x01-engine checkout af9d35f`; `git submodule add https://github.com/getsales-bv/dartbot-cc vendor/dartbot`, then `git -C vendor/dartbot checkout 72c5b77`; commit. Without them `tsconfig.json` does not resolve.
- `npm install` once for `typescript` and `@types/node`.

## Review size

Code 150 lines in 5 files (`src/server.ts`, `src/http/router.ts`, `src/http/errors.ts`, `src/http/handlers/health.ts`, `scripts/smoke.mjs`); new tests 120 lines in 2 files; changes to existing tests 0. 30 minutes of review.
Limits: code 200 lines and 10 files for review, 300 hard; tests 300 lines and 10 files, 500 hard; 60 minutes in total. Above a hard limit, split the unit.

## Open decisions

- None.
