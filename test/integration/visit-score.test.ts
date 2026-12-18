import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playground, total, turn, type Answer } from './play.ts';

const { view, match, input, inputsOf, engineOf } = await playground('visit-score');
const outcome = (answer: Answer) => [answer.body.status, answer.body.error?.code];
const short = (startScore: number, inRule = 'STRAIGHT') => ({ startScore, inRule, outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } });

test('BE-29 a full-score visit is scored as one visit', async () => {
  const gameId = await match();
  const before = await view(gameId);
  const thrower = before.currentTurn.context.competitorId;
  const answer = await input(gameId, total(100));
  assert.deepEqual([answer.body.status, typeof answer.body.acceptedInputId], ['ACCEPTED', 'string']);
  const after = await view(gameId);
  assert.equal(after.state.competitors[thrower].remaining, 401);
  assert.notEqual(after.currentTurn.context.competitorId, thrower);
});

test('BE-29 the form of the first visit holds for the whole match', async () => {
  const byTotal = await match();
  assert.equal((await input(byTotal, total(100))).body.status, 'ACCEPTED');
  assert.deepEqual(outcome(await input(byTotal, turn('T20', 'T20', 'T20'))), ['REJECTED', 'INVALID_GAME_INPUT']);

  const byDarts = await match();
  assert.equal((await input(byDarts, turn('T20', 'T20', 'T20'))).body.status, 'ACCEPTED');
  assert.deepEqual(outcome(await input(byDarts, total(60))), ['REJECTED', 'INVALID_GAME_INPUT']);
});

test('BE-29 an impossible total or finish is rejected', async () => {
  const cases: [number, object][] = [
    [501, total(179)],
    [101, total(120)],
    [169, total(169, 'CHECKOUT', { checkoutAttempts: 1 })],
  ];
  for (const [startScore, given] of cases) {
    const gameId = await match(short(startScore));
    const before = await view(gameId);
    assert.deepEqual(outcome(await input(gameId, given)), ['REJECTED', 'INVALID_GAME_INPUT'], JSON.stringify(given));
    assert.equal(await inputsOf(gameId), 0);
    assert.deepEqual((await view(gameId)).state, before.state);
  }
});

test('BE-29 the opening dart under Double-in and a bust', async () => {
  const doubleIn = await match(short(501, 'DOUBLE'));
  assert.deepEqual(outcome(await input(doubleIn, total(60))), ['REJECTED', 'MISSING_INFORMATION']);
  assert.equal((await input(doubleIn, total(60, 'NORMAL', { openingDart: 1 }))).body.status, 'ACCEPTED');

  const finishing = await match(short(101));
  const { checkoutAttempts: _, ...withoutAttempts } = total(101, 'CHECKOUT');
  assert.deepEqual(outcome(await input(finishing, withoutAttempts)), ['REJECTED', 'MISSING_INFORMATION']);

  const thrower = (await view(finishing)).currentTurn.context.competitorId;
  assert.equal((await input(finishing, total(0, 'BUST'))).body.status, 'ACCEPTED');
  const after = await view(finishing);
  assert.equal(after.state.competitors[thrower].remaining, 101);
  assert.notEqual(after.currentTurn.context.competitorId, thrower);
  // A NORMAL 0 would look the same from outside: the engine itself must have recorded a bust.
  assert.equal((await engineOf(finishing)).state.visits.at(-1)?.bust, true);
});

test('BE-29 a match finished with a full-score checkout completes', async () => {
  const gameId = await match(short(101));
  assert.equal((await input(gameId, total(101, 'CHECKOUT', { checkoutAttempts: 1 }))).body.status, 'ACCEPTED');
  const ended = await view(gameId);
  assert.deepEqual([ended.status, ended.phase], ['COMPLETED', 'COMPLETE']);
});
