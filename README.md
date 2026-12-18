# game-on-backend

The backend of Game On (X01 release 1) for the Dartshopper app: it serves the architect's contract in `api/v1/`, holds every match, applies the rules through the X01 engine and plays the dartbot. Built with the plugin evolve-build; specs in `docs/`, units in `docs/work-units/`.

Product owner: Wijnand van den Heuvel (Evolve Digital, for Dartshopper). Architecture: Alex Vernikov.

## Running it

1. Use Node 22 LTS and clone with `git clone --recurse-submodules` (after a plain clone: `git submodule update --init --recursive`).
2. Install with `npm ci`.
3. Check everything with `npm run verify` (Docker Desktop must run, see below).
4. Run the services locally after `npm run build`: `npm run start:gameplay`, `npm run start:gameplay-worker` and `npm run start:access`, each with the local values of `.env.example` and its service's `.env.<service>.example`.

The two submodules are private GitHub repositories (`getsales-bv/x01-engine-cc` and `getsales-bv/dartbot-cc`): cloning them needs read access to both.

`npm run smoke` (part of `verify`) starts Gameplay's api and worker and Client access from `dist/` on free ports, checks `/livez` of each and `GET /api/v1/games`, plays one turn against the dartbot through `/api/v1`, and stops them.

## The local environment (api/v1)

1. Docker Desktop must run; `npm run env:up` starts PostgreSQL 17 and LocalStack (the FIFO queue `gameon-local-commands.fifo` and the bucket `gameon-local-objects`) and waits until both are healthy.
2. `npm run env:down` stops them; `npm run verify` starts them when they are not running and leaves them running.
3. The local values are in `.env.example`; a variable set in the shell wins, for example `PG_PORT=5433` when 5432 is taken (then also `DATABASE_URL`).
4. `npm run build && npm run start:access` starts the Client access process with `GET /livez` and `GET /readyz`, outside `/api/v1`.
5. `npm run test:integration` runs the tests that need the environment.

## Container images (api/v1)

`npm run images` builds one image per service from `deploy/<service>/Dockerfile`, tagged with the short commit: `client-access:<commit>` and `gameplay:<commit>`. Each holds `dist/`, the production dependencies, `migrations/` and `api/v1/`, runs as the non-root user `node`, and contains no `.env` file. The container's command is the execution role; an unknown role stops with exit code 1 and the list of roles.

| Image | Roles |
|---|---|
| `client-access` | `api` (the HTTP server, default), `migrate` |
| `gameplay` | `api` (the internal HTTP server, default), `worker` (worker, recovery and publisher), `migrate`, `db-init` |

Order per environment: `gameplay db-init` once (schemas and roles), then `migrate` per service, then `api` and `worker`.

Configuration comes from the environment only, by these names (the local values are in `.env.example` and `.env.<service>.example`):

- Both services: `PORT`, `DATABASE_URL`, `PGSSLMODE`, `AWS_REGION`, `AWS_ENDPOINT_URL` (LocalStack only), `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (or the role of the pod), `GAMEPLAY_QUEUE_URL`, `OBJECTS_BUCKET`.
- `client-access`: `GAMEPLAY_INTERNAL_URL`, `IDENTITY_MODE`, `DEV_TOKENS` (development identity only).
- `gameplay`: `COMMAND_DEADLINE_MS` (optional, 15000 by default); for `worker` also `CLIENT_ACCESS_INTERNAL_URL` (without it no update reaches Client access).
- `gameplay db-init`: `DB_ADMIN_URL`, `PGSSLMODE`, `DB_PASSWORD_GAMEPLAY`, `DB_PASSWORD_ACCESS`, `DB_PASSWORD_SCORING`, `DB_PASSWORD_REPORTING`.

`RUN_IMAGE_TESTS=1 node --test test/integration/images.test.ts` builds both images and starts every role against `npm run env:up`; `verify` does not build images.
