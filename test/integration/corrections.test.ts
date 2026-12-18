import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botHandler } from '../../src/gameplay/bot.ts';
import { correctionHandler } from '../../src/gameplay/corrections.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { playground, total, turn } from './play.ts';

const field = await playground('corrections', { handlers: (handlers, db) => ({ ...handlers, BOT_VISIT: botHandler(db, systemPorts), CORRECTION: correctionHandler(db, systemPorts) }) });
const idOf = (session: any, type: string) => session.competitors.find((competitor: any) => competitor.members[0].type === type).id;
// How an accepted input stands in gameplay.inputs: still there, and replaced or voided by the correction's command.
const marked = async (gameId: string, inputId: string) =>
  (await field.db.query('SELECT corrected, corrected_by FROM gameplay.inputs WHERE game_id = $1 AND input_id = $2', [gameId, inputId])).rows[0];
const remaining = async (gameId: string) => Object.fromEntries(Object.entries((await field.view(gameId)).state.competitors).map(([id, progress]: any) => [id, progress.remaining]));
// An accepted input's id.
async function accepted(gameId: string, given: object): Promise<string> {
  const answer = await field.input(gameId, given);
  assert.equal(answer.body.status, 'ACCEPTED', JSON.stringify(answer.body));
  return answer.body.acceptedInputId;
}

test('BE-35 voiding the last turn gives the score and the turn back', async () => {
  const gameId = await field.match();
  const self = (await field.view(gameId)).currentTurn.context;
  const inputId = await accepted(gameId, turn('T20', 'T20', 'T20'));
  const voided = await field.correct(gameId, inputId, null);
  assert.equal(voided.body.status, 'ACCEPTED', JSON.stringify(voided.body));
  const after = await field.view(gameId);
  assert.equal(after.state.competitors[self.competitorId].remaining, 501);
  assert.equal(after.currentTurn.context.competitorId, self.competitorId, 'the same thrower is to throw again');
  assert.deepEqual(await marked(gameId, inputId), { corrected: 'VOIDED', corrected_by: voided.body.commandId });
});

test('BE-35 replacing an earlier turn recalculates the later visits', async () => {
  const gameId = await field.match();
  const session = await field.view(gameId);
  const [self, guest] = [idOf(session, 'SELF'), idOf(session, 'GUEST')];
  const first = await accepted(gameId, turn('T20', 'T20', 'T20'));
  await accepted(gameId, turn('T20', 'T20', 'T20'));
  await accepted(gameId, turn('T20', 'T20', 'T20'));
  assert.deepEqual(await remaining(gameId), { [self]: 141, [guest]: 321 });
  const replaced = await field.correct(gameId, first, turn('S1', 'S1', 'S1'));
  assert.equal(replaced.body.status, 'ACCEPTED', JSON.stringify(replaced.body));
  // 501 - 3 - 180 for the SELF; the GUEST's visit is unchanged.
  assert.deepEqual(await remaining(gameId), { [self]: 318, [guest]: 321 });
  assert.equal((await field.view(gameId)).currentTurn.context.competitorId, guest);
  assert.deepEqual(await marked(gameId, first), { corrected: 'REPLACED', corrected_by: replaced.body.commandId });
});

test('BE-35 a full-score visit is replaced by another total', async () => {
  const gameId = await field.match();
  const session = await field.view(gameId);
  const [self, guest] = [idOf(session, 'SELF'), idOf(session, 'GUEST')];
  const hundred = await accepted(gameId, total(100));
  await accepted(gameId, total(60));
  const replaced = await field.correct(gameId, hundred, total(60));
  assert.equal(replaced.body.status, 'ACCEPTED', JSON.stringify(replaced.body));
  assert.deepEqual(await remaining(gameId), { [self]: 441, [guest]: 441 });
});

test('BE-35 a correction needs the current revision, a known human input and a valid replacement', async () => {
  const gameId = await field.match(undefined, { bot: 10, botStarts: true });
  const thrown = await field.idle(gameId);
  const bot = (await field.db.query(`SELECT i.input_id FROM gameplay.inputs i JOIN gameplay.commands c USING (game_id, command_id) WHERE i.game_id = $1 AND c.kind = 'BOT_VISIT'`, [gameId])).rows[0].input_id;
  const human = await accepted(gameId, turn('T20', 'T20', 'T20'));
  const before = await field.idle(gameId);
  assert.ok(before.revision > thrown.revision);

  const refusals = [
    await field.correct(gameId, human, turn('S1', 'S1', 'S1'), thrown.revision),
    await field.correct(gameId, 'input-unknown', null),
    await field.correct(gameId, bot, null),
    await field.correct(gameId, human, total(60)),
  ];
  assert.deepEqual(refusals.map((answer) => [answer.body.status, answer.body.error?.code]), [
    ['REJECTED', 'REVISION_CONFLICT'],
    ['REJECTED', 'INVALID_REQUEST'],
    ['REJECTED', 'INVALID_GAME_INPUT'],
    ['REJECTED', 'INVALID_GAME_INPUT'],
  ]);
  assert.match(refusals[2]!.body.error.message, /dartbot/i, "the bot's visit is refused as the bot's");
  const after = await field.view(gameId);
  assert.deepEqual([after.revision, after.state], [before.revision, before.state], 'the session is unchanged');
});

test("BE-35 a correction keeps the bot's recorded darts", async () => {
  const gameId = await field.match(undefined, { bot: 10 });
  const first = await accepted(gameId, turn('T20', 'T20', 'T20'));
  const session = await field.idle(gameId);
  const bot = idOf(session, 'DARTBOT');
  const botVisits = async () => (await field.engineOf(gameId)).state.visits.filter((visit) => visit.competitor === bot).map(({ darts, score }) => ({ darts, score }));
  const thrown = await botVisits();
  assert.equal(thrown.length, 1);

  const replaced = await field.correct(gameId, first, turn('S1', 'S1', 'S1'));
  assert.equal(replaced.body.status, 'ACCEPTED', JSON.stringify(replaced.body));
  const after = await field.idle(gameId);
  assert.deepEqual(await botVisits(), thrown, 'the same darts and the same score');
  assert.equal(after.state.competitors[bot].remaining, session.state.competitors[bot].remaining);
  assert.equal(after.state.competitors[idOf(session, 'SELF')].remaining, 498);
});

test('BE-11 CORRECT_INPUT is offered once there is something to correct', async () => {
  const gameId = await field.match();
  const started = await field.view(gameId);
  assert.deepEqual(validateResponse('getSession', 200, started), { ok: true });
  assert.equal(started.availableActions.includes('CORRECT_INPUT'), false, JSON.stringify(started.availableActions));
  await accepted(gameId, turn('T20', 'T20', 'T20'));
  const played = await field.view(gameId);
  assert.deepEqual(validateResponse('getSession', 200, played), { ok: true });
  assert.equal(played.availableActions.includes('CORRECT_INPUT'), true, JSON.stringify(played.availableActions));

  // A bot's visit alone is nothing to correct: the bot starts, and only its visit is in the match.
  const botFirst = await field.match(undefined, { bot: 10, botStarts: true });
  const thrown = await field.idle(botFirst);
  assert.equal((await field.engineOf(botFirst)).entries.length, 1, 'the bot has thrown');
  assert.deepEqual(validateResponse('getSession', 200, thrown), { ok: true });
  assert.equal(thrown.availableActions.includes('CORRECT_INPUT'), false, JSON.stringify(thrown.availableActions));
});

test('BE-35 in a match entered per dart only the last turn can be voided or change its number of darts [proposal]', async () => {
  const gameId = await field.match({ startScore: 101, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 1 } });
  const self = idOf(await field.view(gameId), 'SELF');
  const earlier = await accepted(gameId, turn('S1', 'S1', 'S1'));
  await accepted(gameId, turn('S1', 'S1', 'S1'));
  const last = await accepted(gameId, turn('S1', 'S1', 'S1'));
  const before = await field.view(gameId);

  // T20 T20 from 101 is a two-dart bust, a valid turn on its own: only the number of darts can refuse it here. It goes
  // first, so a void that was wrongly accepted cannot be what refuses it.
  const refusals = [await field.correct(gameId, earlier, turn('T20', 'T20')), await field.correct(gameId, earlier, null)];
  assert.deepEqual(refusals.map((answer) => [answer.body.status, answer.body.error?.code]), [['REJECTED', 'INVALID_GAME_INPUT'], ['REJECTED', 'INVALID_GAME_INPUT']]);
  const unchanged = await field.view(gameId);
  assert.deepEqual([unchanged.revision, unchanged.state], [before.revision, before.state], 'the session is unchanged');

  // The last turn: 98 left before it, checked out with two darts.
  const checkout = await field.correct(gameId, last, turn('T20', 'D19'));
  assert.equal(checkout.body.status, 'ACCEPTED', JSON.stringify(checkout.body));
  const after = await field.view(gameId);
  assert.deepEqual([after.status, after.state.competitors[self].remaining], ['COMPLETED', 0]);
});
