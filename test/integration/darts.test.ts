import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correctionHandler } from '../../src/gameplay/corrections.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { playground, total, turn } from './play.ts';

const field = await playground('darts', { handlers: (handlers, db) => ({ ...handlers, CORRECTION: correctionHandler(db, systemPorts) }) });
const LEG_101 = { startScore: 101, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } };
const hit = (bed: string) => ({ type: 'BOARD_HIT', bed });
const remaining = async (gameId: string, competitorId: string) => (await field.view(gameId)).state.competitors[competitorId].remaining;

test('BE-23 single darts fill one visit until it ends', async () => {
  const gameId = await field.match();
  const context = (await field.view(gameId)).currentTurn.context;
  for (const bed of ['T20', 'S20']) assert.equal((await field.input(gameId, hit(bed))).body.status, 'ACCEPTED');
  const open = (await field.view(gameId)).currentTurn;
  assert.deepEqual([open.context, open.dartsThrown, open.dartsRemaining], [context, 2, 1]);

  // A bounce-out is the third dart: it scores nothing and ends the visit.
  const third = await field.input(gameId, { type: 'BOUNCE_OUT' });
  assert.equal(third.body.status, 'ACCEPTED', JSON.stringify(third.body));
  const after = (await field.view(gameId)).currentTurn;
  assert.notEqual(after.context.competitorId, context.competitorId);
  assert.deepEqual([after.dartsThrown, after.dartsRemaining], [0, 3]);
  assert.equal(await remaining(gameId, context.competitorId), 421);
  assert.equal(await field.inputsOf(gameId), 3);
});

test('BE-23 a single dart that busts ends the visit', async () => {
  const gameId = await field.match(LEG_101);
  const context = (await field.view(gameId)).currentTurn.context;
  assert.equal((await field.input(gameId, hit('T20'))).body.status, 'ACCEPTED');
  // 101 - 60 = 41, and another 60 goes below zero: a bust after the second dart.
  const bust = await field.input(gameId, hit('T20'));
  assert.equal(bust.body.status, 'ACCEPTED', JSON.stringify(bust.body));
  assert.notEqual((await field.view(gameId)).currentTurn.context.competitorId, context.competitorId);
  assert.equal(await remaining(gameId, context.competitorId), 101);

  const late = await field.input(gameId, hit('S1'), context);
  assert.deepEqual([late.body.status, late.body.error?.code], ['REJECTED', 'STALE_CONTEXT']);
  assert.equal(await remaining(gameId, context.competitorId), 101);
});

test('BE-23 open single darts are changed by a correction, not by a new turn', async () => {
  const gameId = await field.match();
  const context = (await field.view(gameId)).currentTurn.context;
  const single = await field.input(gameId, hit('S1'));
  assert.equal(single.body.status, 'ACCEPTED');
  const turnOver = await field.input(gameId, turn('T20', 'T20', 'T20'), context);
  assert.deepEqual([turnOver.body.status, turnOver.body.error?.code], ['REJECTED', 'INVALID_GAME_INPUT']);
  assert.equal((await field.view(gameId)).currentTurn.dartsThrown, 1);

  const voided = await field.correct(gameId, single.body.acceptedInputId, null);
  assert.equal(voided.body.status, 'ACCEPTED', JSON.stringify(voided.body));
  const after = await field.view(gameId);
  assert.deepEqual([after.currentTurn.context, after.currentTurn.dartsThrown, after.state.competitors[context.competitorId].remaining], [context, 0, 501]);
});

test('BE-29 single darts are refused in a full-score match', async () => {
  const gameId = await field.match();
  assert.equal((await field.input(gameId, total(60))).body.status, 'ACCEPTED');
  const before = (await field.view(gameId)).state;
  const single = await field.input(gameId, hit('T20'));
  assert.deepEqual([single.body.status, single.body.error?.code], ['REJECTED', 'INVALID_GAME_INPUT']);
  assert.deepEqual((await field.view(gameId)).state, before);
});
