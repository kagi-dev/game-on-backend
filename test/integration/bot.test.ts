import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { botHandler } from '../../src/gameplay/bot.ts';
import { createDartbotPort } from '../../src/gameplay/engine.ts';
import { systemPorts } from '../../src/gameplay/ports.ts';
import { bundledSchema } from '../../src/shared/contract.ts';
import { playground, total, turn } from './play.ts';

// The dartbot is counted, and the worker can be stopped once between storing a bot visit's darts and its commit;
// a message left by a stopped worker comes back after the queue's visibility timeout of 2 seconds.
let asked = 0;
let stopNext = false;
const field = await playground('bot', {
  visibilitySeconds: 2,
  handlers: (handlers, db) => {
    const bot = botHandler(db, systemPorts, (options) => {
      const port = createDartbotPort(options);
      return { throwVisitWithMm: (request) => (asked++, port.throwVisitWithMm(request)) };
    });
    return {
      ...handlers,
      BOT_VISIT: async (command, session) => {
        const answer = await bot(command, session);
        if (stopNext) {
          stopNext = false;
          throw new Error('the worker stopped before the commit');
        }
        return answer;
      },
    };
  },
});

const LEVEL = 10;
const idOf = (session: any, type: string) => session.competitors.find((competitor: any) => competitor.members[0].type === type).id;
const botCommands = async (gameId: string) =>
  (await field.db.query(`SELECT command_id, base_revision, status FROM gameplay.commands WHERE game_id = $1 AND kind = 'BOT_VISIT' ORDER BY dispatch_position`, [gameId])).rows;
const botInputs = async (gameId: string) =>
  (await field.db.query(`SELECT i.input FROM gameplay.inputs i JOIN gameplay.commands c USING (game_id, command_id) WHERE i.game_id = $1 AND c.kind = 'BOT_VISIT' ORDER BY i.revision`, [gameId])).rows.map((row) => row.input);
const botVisits = async (gameId: string) => (await field.engineOf(gameId)).entries.filter((entry) => entry.command.type === 'botVisit').map((entry) => entry.command as any);

test("BE-09 after a human turn the bot's visit is committed through the queue", async () => {
  const gameId = await field.match(undefined, { bot: LEVEL });
  const before = await field.view(gameId);
  const [human, bot] = [idOf(before, 'SELF'), idOf(before, 'DARTBOT')];
  const answer = await field.input(gameId, turn('T20', 'T20', 'T20'));
  assert.equal(answer.body.status, 'ACCEPTED', JSON.stringify(answer.body));
  const [admitted] = await botCommands(gameId);
  assert.deepEqual([admitted?.command_id, Number(admitted?.base_revision)], [`bot-${answer.body.revision}`, answer.body.revision]);
  // Admitted in the commit of the human turn: now() is the transaction's start, so the bot command's admission and
  // the human input's acceptance carry the same time only when they were written in one transaction.
  const { rows: [times] } = await field.db.query(
    `SELECT c.admitted_at = i.accepted_at AS same FROM gameplay.commands c, gameplay.inputs i WHERE c.game_id = $1 AND c.command_id = $2 AND i.game_id = $1 AND i.input_id = $3`,
    [gameId, `bot-${answer.body.revision}`, answer.body.acceptedInputId],
  );
  assert.equal(times?.same, true, 'admitted in the same transaction as the human turn');

  const after = await field.idle(gameId);
  assert.deepEqual((await botCommands(gameId)).map((command) => command.status), ['ACCEPTED']);
  assert.deepEqual([after.revision, after.currentTurn.context.competitorId], [answer.body.revision + 1, human]);
  assert.ok(after.state.competitors[bot].remaining < 501, JSON.stringify(after.state));
  assert.equal(after.state.competitors[human].remaining, 321);
});

test('BE-09 a bot that starts throws right after START', async () => {
  const gameId = await field.match(undefined, { bot: LEVEL, botStarts: true });
  const after = await field.idle(gameId);
  // START made revision after.revision - 1, and admitted the bot's visit in that commit.
  assert.deepEqual(await botCommands(gameId), [{ command_id: `bot-${after.revision - 1}`, base_revision: String(after.revision - 1), status: 'ACCEPTED' }]);
  assert.equal(after.currentTurn.context.competitorId, idOf(after, 'SELF'));
  assert.ok(after.state.competitors[idOf(after, 'DARTBOT')].remaining < 501, JSON.stringify(after.state));
  assert.equal((await botVisits(gameId)).length, 1);
});

test('BE-09 a bot visit delivered again applies the stored darts and samples once', async () => {
  asked = 0;
  stopNext = true;
  const gameId = await field.match(undefined, { bot: LEVEL, botStarts: true });
  const after = await field.idle(gameId);
  assert.equal(stopNext, false, 'the first delivery was stopped before its commit');
  assert.equal(asked, 1, 'the dartbot is asked once');
  assert.deepEqual((await botCommands(gameId)).map((command) => command.status), ['ACCEPTED']);
  const [visits, inputs] = [await botVisits(gameId), await botInputs(gameId)];
  assert.deepEqual([visits.length, inputs.length], [1, 1], 'the visit is committed once');
  assert.deepEqual(inputs[0].darts.map((dart: any) => dart.input.bed), visits[0].darts.map((dart: any) => dart.bed));
  assert.equal(after.currentTurn.context.competitorId, idOf(after, 'SELF'));
});

test("BE-28 each bot dart is stored with its bed, target and landing point", async () => {
  const gameId = await field.match(undefined, { bot: LEVEL, botStarts: true });
  await field.idle(gameId);
  const [[input], [visit]] = [await botInputs(gameId), await botVisits(gameId)];
  assert.equal(input?.type, 'BOT_VISIT', JSON.stringify(input ?? null));
  assert.equal(input.darts.length, visit.darts.length);
  const boardHit = new Ajv2020({ strict: false }).compile(bundledSchema('BoardHitInput'));
  input.darts.forEach((dart: any, i: number) => {
    const thrown = visit.darts[i];
    assert.ok(boardHit(dart.input), JSON.stringify(boardHit.errors));
    const { x, y } = thrown.landingMm;
    assert.deepEqual(dart.input, { type: 'BOARD_HIT', bed: thrown.bed, impact: { xMm: x, yMm: y }, distanceFromBullMm: Math.hypot(x, y) });
    assert.deepEqual(dart.target, thrown.aim);
  });
});

test('BE-09 a whole match against the bot completes through /api/v1', async () => {
  const gameId = await field.match({ startScore: 101, inRule: 'STRAIGHT', outRule: 'DOUBLE', match: { format: 'LEGS', legsToWin: 2 } }, { bot: 1 });
  let now = await field.idle(gameId);
  // The human finishes 101 in every visit; in the second leg the bot starts and has thrown before the human's turn.
  for (let visit = 0; visit < 6 && now.status !== 'COMPLETED'; visit++, now = await field.idle(gameId)) {
    assert.equal(now.currentTurn.context.competitorId, idOf(now, 'SELF'), 'the human is to throw');
    const answer = await field.input(gameId, turn('T20', 'S1', 'D20'));
    assert.equal(answer.body.status, 'ACCEPTED', JSON.stringify(answer.body));
  }
  assert.deepEqual([now.status, now.phase], ['COMPLETED', 'COMPLETE']);
  assert.ok((await botVisits(gameId)).length >= 1, 'the bot has thrown');
});

test("BE-29 with the bot starting, the human's first input still fixes the form and keeps the bot's visit", async () => {
  for (const [first, form, left] of [[total(60), 'manualPerVisit', 441], [turn('T20', 'T20', 'T20'), 'manualPerDart', 321]] as const) {
    const gameId = await field.match(undefined, { bot: LEVEL, botStarts: true });
    const before = await field.idle(gameId);
    const thrown = await field.engineOf(gameId);
    assert.equal(thrown.entries.length, 1, 'the bot has thrown');
    const answer = await field.input(gameId, first);
    assert.equal(answer.body.status, 'ACCEPTED', JSON.stringify(answer.body));
    const engine = await field.engineOf(gameId);
    assert.equal(engine.state.entryMode, form);
    // The same darts and the same score; only the form the visit is recorded in follows the match's.
    const kept = ({ competitor, darts, score, bust }: any) => ({ competitor, darts, score, bust });
    assert.deepEqual([engine.entries[0]!.command, kept(engine.state.visits[0])], [thrown.entries[0]!.command, kept(thrown.state.visits[0])]);
    const bot = idOf(before, 'DARTBOT');
    assert.equal((await field.view(gameId)).state.competitors[idOf(before, 'SELF')].remaining, left);
    assert.equal(before.state.competitors[bot].remaining, 501 - engine.state.visits[0]!.score!);
  }
});
