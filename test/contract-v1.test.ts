import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { validateRequest, validateResponse } from '../src/shared/contract.ts';

const contractFile = (name: string) => readFileSync(new URL(`../api/v1/${name}`, import.meta.url));
const contract = parse(contractFile('openapi.yaml').toString('utf8'));
const schemas = contract.components.schemas;

// The SHA-256 of the files at getsales-bv/gameon-architecture, commit c2a84fc, path api/v1/.
const ARCHITECT_C2A84FC = {
  'openapi.yaml': 'c8799ee054b3ab310ceda4c167a787a341b729d881d55647fd2b360083200ba3',
  'autoscoring.openapi.yaml': '8f54374f52226f5b5e1aa2ddb1a240ff2aab9bb361503d83e4f64e78b3dae26c',
};

const submitInputExamples = Object.entries(
  contract.paths['/sessions/{sessionId}/inputs'].post.requestBody.content['application/json'].examples as Record<string, { value: unknown }>,
);

// One X01 definition, built from the contract's own schemas.
const x01Definition = {
  code: 'X01',
  name: 'X01',
  rulesVersion: '2',
  configurationSchema: schemas.X01Configuration,
  participantModes: ['INDIVIDUAL'],
  acceptedInputTypes: ['VISIT_SCORE', 'BOARD_HIT'],
  botSupport: true,
  metrics: [],
  inputSchemas: { VISIT_SCORE: schemas.VisitScoreInput, BOARD_HIT: schemas.BoardHitInput },
};

test('BE-02 the request examples of submitInput validate against api/v1', () => {
  assert.ok(submitInputExamples.length > 0);
  for (const [name, example] of submitInputExamples) {
    assert.deepEqual(validateRequest('submitInput', example.value), { ok: true }, name);
  }
});

test('BE-02 a submitInput request without commandId is rejected with an error naming commandId', () => {
  const { commandId: _, ...body } = submitInputExamples[0]![1].value as Record<string, unknown>;
  const result = validateRequest('submitInput', body);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.errors.some((error) => error.includes('commandId')), JSON.stringify(result));
});

test('BE-02 a listGames response with a game without code is rejected', () => {
  assert.deepEqual(validateResponse('listGames', 200, [x01Definition]), { ok: true });
  const { code: _, ...withoutCode } = x01Definition;
  const result = validateResponse('listGames', 200, [withoutCode]);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.errors.some((error) => error.includes('code')), JSON.stringify(result));
});

test('BE-02 the contract in api/v1 is the architect\'s c2a84fc, byte for byte', () => {
  for (const [name, sha256] of Object.entries(ARCHITECT_C2A84FC)) {
    assert.equal(createHash('sha256').update(contractFile(name)).digest('hex'), sha256, name);
  }
});
