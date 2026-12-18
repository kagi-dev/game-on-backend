import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { parse } from 'yaml';
import { configurationSchema, getGameDefinition, listGames } from '../src/gameplay/catalogue.ts';
import { catalogue } from '../src/gameplay/engine.ts';
import { buildServer } from '../src/gameplay/server.ts';
import { loadConfig } from '../src/shared/config.ts';
import { validateResponse } from '../src/shared/contract.ts';

const contract = parse(readFileSync(new URL('../api/v1/openapi.yaml', import.meta.url), 'utf8'));
const engine = catalogue().games[0]!;
const INPUT_TYPES = ['BOARD_HIT', 'MANUAL_TURN', 'VISIT_SCORE', 'INTENT_CONFIRMATION'];

// A schema of the definition is standalone: a fresh Ajv without the contract must compile it.
function compile(schema: unknown) {
  const ajv = new Ajv2020({ strict: false });
  addFormats.default(ajv);
  return ajv.compile(schema as object);
}

// Every example the contract gives for an input type, wherever it appears under an example or examples key.
function examplesOf(type: string): unknown[] {
  const found: unknown[] = [];
  const walk = (node: unknown, inExample: boolean): void => {
    if (Array.isArray(node)) return node.forEach((item) => walk(item, inExample));
    if (node === null || typeof node !== 'object') return;
    if (inExample && (node as { type?: unknown }).type === type) found.push(node);
    for (const [key, value] of Object.entries(node)) walk(value, inExample || key === 'example' || key === 'examples');
  };
  walk(contract, false);
  return found;
}

const config = loadConfig({
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  AWS_REGION: 'eu-central-1',
  GAMEPLAY_QUEUE_URL: 'http://127.0.0.1:1/queue/none.fifo',
  OBJECTS_BUCKET: 'none',
});

test("BE-06 listGames returns X01 only, valid against the contract's GameDefinition", () => {
  const games = listGames();
  assert.deepEqual(games.map((game) => game.code), ['X01']);
  assert.deepEqual(validateResponse('listGames', 200, games), { ok: true });
  assert.deepEqual(validateResponse('getGameDefinition', 200, getGameDefinition('X01')), { ok: true });
  assert.equal(getGameDefinition('CRICKET'), null);
});

test("BE-06 the configuration schema follows the engine's catalogue", () => {
  const schema = getGameDefinition('X01')?.configurationSchema;
  assert.ok(schema, 'X01 has a configuration schema');
  const valid = compile(schema);
  const configuration = { startScore: 501, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 3 } };
  assert.equal(valid(configuration), true, JSON.stringify(valid.errors));
  assert.equal(valid({ ...configuration, startScore: engine.startScore.max + 1 }), false);
  assert.equal(valid({ ...configuration, startScore: engine.startScore.min - 1 }), false);
  assert.equal(valid({ ...configuration, match: { format: 'ROUNDS', legsToWin: 3 } }), false);
  const { properties } = schema as { properties: Record<string, { minimum?: number; maximum?: number }> };
  assert.deepEqual([properties.startScore!.minimum, properties.startScore!.maximum], [engine.startScore.min, engine.startScore.max]);
  for (const format of engine.formats) {
    const match = format === 'sets' ? { format: 'SETS', setsToWin: 2, legsPerSet: 3 } : { format: 'LEGS', legsToWin: 3 };
    assert.equal(valid({ ...configuration, match }), true, format);
  }
  for (const rule of engine.inRules) assert.equal(valid({ ...configuration, inRule: rule.toUpperCase() }), true, rule);
  assert.deepEqual(schema, configurationSchema(engine));
  // The engine's limits equal the contract's today; a narrower entry shows that the schema follows the engine, not the contract.
  const narrower = compile(configurationSchema({ ...engine, startScore: { min: 101, max: 501 }, inRules: ['straight'], outRules: ['double'], formats: ['legs'] }));
  assert.equal(narrower(configuration), true, JSON.stringify(narrower.errors));
  assert.equal(narrower({ ...configuration, startScore: 502 }), false);
  assert.equal(narrower({ ...configuration, startScore: 100 }), false);
  assert.equal(narrower({ ...configuration, inRule: 'DOUBLE' }), false);
  assert.equal(narrower({ ...configuration, outRule: 'MASTER' }), false);
  assert.equal(narrower({ ...configuration, match: { format: 'SETS', setsToWin: 2, legsPerSet: 3 } }), false);
});

test("BE-06 the input schemas are the contract's own and require checkoutAttempts for a visit score", () => {
  const definition = getGameDefinition('X01');
  assert.deepEqual(definition?.acceptedInputTypes, INPUT_TYPES);
  const inputSchemas = definition?.inputSchemas as Record<string, unknown>;
  assert.deepEqual(Object.keys(inputSchemas).sort(), [...INPUT_TYPES].sort());
  for (const type of INPUT_TYPES) {
    const valid = compile(inputSchemas[type]);
    for (const example of examplesOf(type)) assert.equal(valid(example), true, `${type} ${JSON.stringify(example)} ${JSON.stringify(valid.errors)}`);
  }
  assert.ok(['BOARD_HIT', 'MANUAL_TURN', 'VISIT_SCORE'].every((type) => examplesOf(type).length > 0));
  const visit = compile(inputSchemas.VISIT_SCORE);
  const { checkoutAttempts: _, ...withoutAttempts } = examplesOf('VISIT_SCORE')[0] as Record<string, unknown>;
  assert.equal(visit(withoutAttempts), false);
  assert.equal(compile(inputSchemas.INTENT_CONFIRMATION)({ type: 'INTENT_CONFIRMATION', inputId: 'input-1', intent: 'SETUP' }), true);
});

test('BE-06 exactly the three leaderboard figures are rankable', () => {
  const metrics = (getGameDefinition('X01')?.metrics ?? []) as { code: string; rankable: boolean }[];
  assert.deepEqual(metrics.map((metric) => metric.code), [
    'threeDartAverage', 'firstNineAverage', 'checkoutPercentage', 'checkoutAttempts', 'checkoutSuccesses', 'averageDartsPerLeg',
    'highestScore', 'highestFinish', 'count180', 'count140Plus', 'count100Plus', 'count60Plus', 'busts', 't20Hits', 'bestLeg',
    'worstLeg', 'matchesPlayed', 'matchesWon',
  ]);
  assert.deepEqual(metrics.filter((metric) => metric.rankable).map((metric) => metric.code), ['threeDartAverage', 'highestFinish', 'count180']);
});

test('BE-06 Gameplay serves the X01 definition internally and 404 NOT_FOUND for another game', async (t) => {
  const app = buildServer(config, { db: new pg.Pool({ connectionString: config.databaseUrl }), send: async () => {} });
  t.after(() => app.close());
  const x01 = await app.inject({ method: 'GET', url: '/internal/games/X01' });
  assert.equal(x01.statusCode, 200);
  assert.deepEqual(x01.json(), getGameDefinition('X01'));
  const all = await app.inject({ method: 'GET', url: '/internal/games' });
  assert.deepEqual(all.json(), listGames());
  const cricket = await app.inject({ method: 'GET', url: '/internal/games/CRICKET' });
  assert.equal(cricket.statusCode, 404);
  assert.equal(cricket.json().code, 'NOT_FOUND');
  assert.deepEqual(validateResponse('getGameDefinition', 404, cricket.json()), { ok: true });
});
