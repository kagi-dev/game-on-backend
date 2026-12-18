// The engine adapter: the only module of the new code that reaches vendor/x01-engine and vendor/dartbot (BE-01, BE-06).
// When the engine and the dartbot move to src/gameplay/X01/, only this module changes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootDir } from '../shared/paths.ts';

export { ENGINE_VERSION, RULES_VERSION, apply, catalogue, createSession as createEngineSession, exportLog, nextBotRequest, rebuildFromExport, status as engineStatus } from '../../vendor/x01-engine/src/index.ts';
export type { BotDart, BotRequest, LogExport, MatchState, SessionHeaderInput } from '../../vendor/x01-engine/src/index.ts';
export { createDartbotPort } from '../../vendor/dartbot/src/index.ts';
export type { BotDartMm, BotHistoryVisit } from '../../vendor/dartbot/src/index.ts';
// The dartbot does not export its levels through index.ts (PO decision 6 November 2026, WU7).
export { BOT_LEVELS } from '../../vendor/dartbot/src/bron/constants/botLevels.ts';

export const DARTBOT_VERSION: string = JSON.parse(readFileSync(join(rootDir, 'vendor', 'dartbot', 'package.json'), 'utf8')).version;
