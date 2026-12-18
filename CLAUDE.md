# CLAUDE.md, game-on-backend

The backend of Game On (X01 release 1) for the Dartshopper app, rebuilt from WU23 on the architect's contract `api/v1/` and architecture (`docs/architecture.md` 0.6.0). It holds every match, applies the rules through the X01 engine and plays the dartbot. Product owner: Wijnand van den Heuvel (Evolve Digital, for Dartshopper). Architect: Alex Vernikov. When the rebuild is done, everything is pushed to this repository and work here stops; the architect merges it into `game-on-backend` and checks it.

## Werkwijze

Deze repo wordt gebouwd met de plugin evolve-build. De werkafspraken van de plugin gelden altijd; de regels hieronder vullen ze aan voor dit project.

- Bouw alleen wat in de unit staat. De unit staat in `docs/work-units/`, de specs in `docs/prd.md` en `docs/architecture.md`, het contract in `api/v1/`.
- Gebruik de skill `build-unit` om een unit te bouwen en `review-unit` om hem te laten reviewen.
- Een unit is klaar als `npm run verify` slaagt en de review akkoord is. De product owner merget.
- Voortgang en status alleen via `node .build/bin/build.mjs`.
- Code, tests, commits en units in het Engels; dit bestand en de voortgang mogen Nederlands zijn.

## Het contract

- `api/v1/openapi.yaml` en `api/v1/autoscoring.openapi.yaml` zijn een ongewijzigde kopie van `getsales-bv/gameon-architecture` op commit `c2a84fc`. Ze zijn bevroren en tijdens de bouw beschermd. Nooit wijzigen, ook niet "even". Past iets niet in het contract: stap `blocked`, en de product owner overlegt met de architect.
- Elke request en response van de nieuwe code wordt gecontroleerd met `src/shared/contract.ts`. Geen eigen kopie van een contractvorm in de code.

## Technische kaders (nieuwe code, vanaf WU23)

- Node 22.18 of hoger, TypeScript 5.9 of hoger, ES modules met `.ts`-imports. Tests draaien op de `.ts`-bron met `node --test`; `tsc` bouwt `dist/` (niet in git).
- Vier services, elk een eigen map: `src/access` (Client access), `src/gameplay` (Gameplay), `src/scoring` (Scoring integrations), `src/reporting` (Results and reporting); gedeeld in `src/shared`. Een service gebruikt de data van een andere service nooit rechtstreeks, alleen via diens interface.
- Runtime-afhankelijkheden zoals in de architectuur: `fastify`, `ajv` met `ajv-formats`, `pg`, `@aws-sdk/client-sqs`, `@aws-sdk/client-s3`, `yaml`. Een nieuwe afhankelijkheid alleen als de unit hem noemt.
- Configuratie alleen via omgevingsvariabelen, gelezen in `src/shared/config.ts`. Lokaal komen ze uit `.env.example`; de hosting vult ze per service uit de runtime-secret.
- PostgreSQL is de enige bron van de waarheid. Geen speltoestand in het geheugen van een proces tussen twee verzoeken. Een toestandswijziging commit alleen op de revisie die gelezen is.
- Commando's van één spel gaan via de FIFO-wachtrij met `MessageGroupId` = spel-ID en `MessageDeduplicationId` = `commandId`.
- De engine en de dartbot blijven submodules in `vendor/` en worden nooit gewijzigd. Nieuwe Gameplay-code bereikt ze via één eigen engine-adapter; de architect verplaatst ze bij het samenvoegen naar `src/gameplay/X01/`, en dan verandert alleen die adapter.
- De engine is de enige autoriteit. De backend rekent niets uit over score, bust, checkout, legs, sets of statistiek.
- De lokale omgeving (`npm run env:up`: PostgreSQL 17 en LocalStack 4.9.2 met de FIFO-wachtrij en de bucket) lijkt op de infra. Docker Desktop moet draaien voor `npm run verify`.
- Nooit een secret of token in code, tests, fixtures of voortgang. `.env.example` bevat alleen lokale waarden.
- `verify` = typecheck, unittests, de lokale omgeving starten, integratietests, build en de smoketest.

## Volgorde van de units

Gemerged voor de herbouw: WU1 tot en met WU22 (het oude contract, 4 tot 21 november 2026).

De herbouw, lijst goedgekeurd door de product owner op 23 november 2026:

1. WU23 Lokale omgeving, contractcontrole, health-checks (gemerged 23 nov, PR #25).
2. WU24 Spellijst en X01-definitie, de engine-adapter (BE-06).
3. WU25 Database-initialisatie per service, Gameplay-opslag met revisie, migraties (BE-15, BE-16).
4. WU26 Commando's vastleggen bij binnenkomst (BE-08, BE-31).
5. WU27 Wachtrij SQS FIFO en worker (BE-24, BE-17, BE-31); WU27b intern toelatingspunt met wachtbudget van 500 ms, interne statusopvraag en herstel van mislukte verzendingen (BE-31).
6. WU28 Sessie aanmaken in Gameplay, afgebakende omvang (BE-07, BE-42); WU28b `createSession` en `resolveSessionCreation` op `/api/v1` met `Idempotency-Key` en eigen data van Client access (BE-07).
7. WU29 Levensloop, lezen, lijst, toegang, status (BE-33, BE-11, BE-13, BE-14).
8. WU30 `MANUAL_TURN` en `BOARD_HIT`, context, één effect per worp (BE-23, BE-32, BE-17, BE-30).
9. WU31 Full score met de vormregel (BE-29).
10. WU32 De bot als gegenereerd commando (BE-09, BE-28).
11. WU33 Checkoutvraag en correcties (BE-36, BE-35).
12. WU34 Camera: bronnen en observaties (BE-34).
13. WU35 Publisher en updatefeed (BE-37, BE-41).
14. WU36 Dartshopper-token (BE-05, BE-22), na antwoord van de tech lead van Dartshopper.
15. WU37 De oude backend opruimen.
16. WU38 tot en met WU41 Resultaat en geschiedenis, statistieken, ranglijsten, archief en exports.

## Open punten die als voorstel worden gebouwd

- Architectuur A1 (interne HTTP tussen services), A2 (LocalStack), A3 (verwerkingsdeadline per commando), A6 tot en met A8: zoals voorgesteld in `docs/architecture.md`; de architect controleert bij het samenvoegen.
- TLS naar PostgreSQL staat lokaal uit en is instelbaar met `PGSSLMODE` (besluit PO bij WU23).
