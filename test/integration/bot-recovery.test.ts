import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { admit } from '../../src/gameplay/admission.ts';
import { botHandler } from '../../src/gameplay/bot.ts';
import { createDartbotPort } from '../../src/gameplay/engine.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { recover } from '../../src/gameplay/recovery.ts';
import { validateResponse } from '../../src/shared/contract.ts';
import { playground, turn } from './play.ts';

// Recovery acts on the test's own games only, whatever other test files left in the shared database (WU35c).
// Generated commands get a deadline of 1.5 seconds. While `down` is set, the worker stops every bot visit after its
// darts are stored and before its commit, as a worker that is not running would leave it: the visit expires.
const DEADLINE_MS = 1500;
let asked = 0;
let down = false;
const field = await playground('bot-recovery', {
  visibilitySeconds: 1,
  deadlineMs: DEADLINE_MS,
  handlers: (handlers, db) => {
    const bot = botHandler(db, systemPorts, (options) => {
      const port = createDartbotPort(options);
      return { throwVisitWithMm: (request) => (asked++, port.throwVisitWithMm(request)) };
    });
    return {
      ...handlers,
      BOT_VISIT: async (command, session) => {
        const answer = await bot(command, session);
        if (down) throw new Error('no worker runs');
        return answer;
      },
    };
  },
});

const idOf = (session: any, type: string) => session.competitors.find((competitor: any) => competitor.members[0].type === type).id;
const botCommands = async (gameId: string) =>
  (await field.db.query(`SELECT command_id, status FROM gameplay.commands WHERE game_id = $1 AND kind = 'BOT_VISIT' ORDER BY dispatch_position`, [gameId])).rows.map((row) => [row.command_id, row.status]);
const botInputs = async (gameId: string) =>
  Number((await field.db.query(`SELECT count(*) FROM gameplay.inputs i JOIN gameplay.commands c USING (game_id, command_id) WHERE i.game_id = $1 AND c.kind = 'BOT_VISIT'`, [gameId])).rows[0].count);

// A match against the bot in which the human has thrown and the bot's visit expired.
async function expiredBot() {
  down = true;
  const gameId = await field.match(undefined, { bot: 10 });
  const answer = await field.input(gameId, turn('T20', 'T20', 'T20'));
  assert.equal(answer.body.status, 'ACCEPTED', JSON.stringify(answer.body));
  await sleep(DEADLINE_MS + 500);
  return { gameId, moment: answer.body.revision as number };
}

test('BE-09 an expired bot visit is admitted again with the same darts', async () => {
  asked = 0;
  const { gameId, moment } = await expiredBot();
  down = false;
  await recover(field.db, field.send, DEADLINE_MS, [gameId]);
  const after = await field.idle(gameId);
  assert.deepEqual(await botCommands(gameId), [[`bot-${moment}`, 'EXPIRED'], [`bot-${moment}-2`, 'ACCEPTED']]);
  assert.equal(after.currentTurn?.context.competitorId, idOf(after, 'SELF'), 'the human is to throw');
  assert.equal(await botInputs(gameId), 1);
  assert.equal(asked, 1, 'the dartbot is asked once for that moment');
});

test('BE-09 recovery admits one new attempt at a time', async () => {
  const { gameId, moment } = await expiredBot();
  await recover(field.db, field.send, DEADLINE_MS, [gameId]);
  assert.deepEqual(await botCommands(gameId), [[`bot-${moment}`, 'EXPIRED'], [`bot-${moment}-2`, 'PENDING']]);
  await recover(field.db, field.send, DEADLINE_MS, [gameId]);
  assert.deepEqual(await botCommands(gameId), [[`bot-${moment}`, 'EXPIRED'], [`bot-${moment}-2`, 'PENDING']], 'nothing more while the attempt is pending');

  // The match goes on once a worker runs again, so the game leaves nothing behind for other recovery passes.
  down = false;
  for (let pass = 0; pass < 5 && (await field.idle(gameId)).currentTurn?.context.competitorId !== idOf(await field.view(gameId), 'SELF'); pass++) {
    await recover(field.db, field.send, DEADLINE_MS, [gameId]);
  }
  assert.equal(await botInputs(gameId), 1);
});

test('BE-08 command ids starting with bot- are reserved for the backend', async () => {
  const gameId = await field.match();
  const now = await field.view(gameId);
  const sent = [
    await field.request('POST', `/api/v1/sessions/${gameId}/inputs`, { commandId: 'bot-7', baseRevision: now.revision, context: now.currentTurn.context, input: turn('T20', 'T20', 'T20') }),
    await field.request('POST', `/api/v1/sessions/${gameId}/commands`, { commandId: 'bot-7', baseRevision: now.revision, action: 'ABORT' }),
  ];
  for (const [answer, operationId] of [[sent[0]!, 'submitInput'], [sent[1]!, 'submitSessionCommand']] as const) {
    assert.deepEqual([answer.statusCode, answer.json().code], [400, 'INVALID_REQUEST'], answer.body);
    assert.deepEqual(validateResponse(operationId, 400, answer.json()), { ok: true });
  }
  assert.equal(Number((await field.db.query('SELECT count(*) FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [gameId, 'bot-7'])).rows[0].count), 0, 'Gameplay records nothing');
});

test('BE-09 bot recovery tests act on their own games only', async () => {
  // Two games outside the filter: one only stuck (an expired bot visit, nothing pending), one with commands waiting.
  const stuck = await expiredBot();
  const other = await expiredBot();
  // The other game also has a command still waiting to be sent and one past its deadline: work for each query.
  const now = await field.view(other.gameId);
  const waiting = (deadlineMs: number) => ({ gameId: other.gameId, commandId: `cmd-${randomUUID()}`, kind: 'INPUT', payload: turn('S1', 'S1', 'S1'), baseRevision: now.revision, context: now.currentTurn.context, deadlineMs });
  const [unsent, overdue] = [waiting(15000), waiting(1)];
  for (const { deadlineMs, ...command } of [unsent, overdue]) await admit(field.db, command, deadlineMs);
  const own = await expiredBot();
  const stateOf = async (commandId: string) =>
    (await field.db.query('SELECT admission, status FROM gameplay.commands WHERE game_id = $1 AND command_id = $2', [other.gameId, commandId])).rows[0];
  down = false;
  await recover(field.db, field.send, DEADLINE_MS, [own.gameId]);
  await field.idle(own.gameId);
  assert.deepEqual(await botCommands(own.gameId), [[`bot-${own.moment}`, 'EXPIRED'], [`bot-${own.moment}-2`, 'ACCEPTED']]);
  // Nothing of the other games is sent, expired or admitted again.
  assert.deepEqual(await botCommands(stuck.gameId), [[`bot-${stuck.moment}`, 'EXPIRED']], 'no new bot visit for the stuck game');
  assert.deepEqual(await botCommands(other.gameId), [[`bot-${other.moment}`, 'EXPIRED']], 'no new bot visit');
  assert.deepEqual([await stateOf(unsent.commandId), await stateOf(overdue.commandId)], [{ admission: 'RECORDED', status: 'PENDING' }, { admission: 'RECORDED', status: 'PENDING' }]);

  // The other games go on too, so they leave nothing behind: commands sent or expired, then the bot throws.
  for (const game of [stuck, other]) {
    for (let pass = 0; pass < 4 && (await botInputs(game.gameId)) === 0; pass++) {
      await recover(field.db, field.send, DEADLINE_MS, [game.gameId]);
      await field.idle(game.gameId);
    }
    assert.equal(await botInputs(game.gameId), 1);
  }
});
