// The games Gameplay offers, in the shape of the contract's GameDefinition (BE-06): X01 only (BE-42), its configuration
// narrowed to what the engine's catalogue accepts, and the contract's own schemas for configuration and input.
import { bundledSchema } from '../shared/contract.ts';
import { RULES_VERSION, catalogue } from './engine.ts';

export type GameDefinition = Record<string, unknown>;

// The figures of BE-20 under the engine's field names [proposal, approved 23 November 2026]; rankable as BE-39.
const METRICS: [code: string, unit: string, description: string][] = [
  ['threeDartAverage', 'POINTS', 'Points per three darts.'],
  ['firstNineAverage', 'POINTS', 'Points per three darts over the first nine darts of each leg.'],
  ['checkoutPercentage', 'PERCENT', 'Successful checkout attempts as a share of all checkout attempts.'],
  ['checkoutAttempts', 'COUNT', 'Darts the engine counts as checkout attempts.'],
  ['checkoutSuccesses', 'COUNT', 'Checkout attempts that finished the leg.'],
  ['averageDartsPerLeg', 'DARTS', 'Darts per won leg.'],
  ['highestScore', 'POINTS', 'The highest visit score.'],
  ['highestFinish', 'POINTS', 'The highest finishing visit.'],
  ['count180', 'COUNT', 'Visits of 180.'],
  ['count140Plus', 'COUNT', 'Visits of 140 to 179.'],
  ['count100Plus', 'COUNT', 'Visits of 100 to 139.'],
  ['count60Plus', 'COUNT', 'Visits of 60 to 99.'],
  ['busts', 'COUNT', 'Busted visits.'],
  ['t20Hits', 'COUNT', 'Darts in treble 20.'],
  ['bestLeg', 'DARTS', 'The fewest darts in a won leg.'],
  ['worstLeg', 'DARTS', 'The most darts in a won leg.'],
  ['matchesPlayed', 'COUNT', 'Completed matches.'],
  ['matchesWon', 'COUNT', 'Completed matches won.'],
];
const RANKABLE = ['threeDartAverage', 'highestFinish', 'count180'];

const INPUT_SCHEMAS: Record<string, string> = {
  BOARD_HIT: 'BoardHitInput',
  MANUAL_TURN: 'ManualTurnInput',
  VISIT_SCORE: 'X01VisitInput',
  INTENT_CONFIRMATION: 'IntentConfirmationInput',
};

const upper = (values: readonly string[]): string[] => values.map((value) => value.toUpperCase());

// What the engine's catalogue says about one game's configuration.
export interface CatalogueEntry {
  startScore: { min: number; max: number };
  inRules: readonly string[];
  outRules: readonly string[];
  formats: readonly string[];
}

// The contract's X01Configuration as a standalone schema, narrowed to what the engine's catalogue entry accepts.
export function configurationSchema(engine: CatalogueEntry): Record<string, any> {
  const configuration = bundledSchema('X01Configuration');
  const { properties, $defs } = configuration;
  properties.startScore = { ...properties.startScore, minimum: engine.startScore.min, maximum: engine.startScore.max };
  properties.inRule = { ...properties.inRule, enum: upper(engine.inRules) };
  properties.outRule = { ...properties.outRule, enum: upper(engine.outRules) };
  $defs.MatchLength = { ...$defs.MatchLength, oneOf: $defs.MatchLength.oneOf.filter((length: { properties: { format: { const: string } } }) => upper(engine.formats).includes(length.properties.format.const)) };
  return configuration;
}

function x01Definition(): GameDefinition {
  const engine = catalogue().games.find((game) => game.game === 'X01')!;
  return {
    code: 'X01',
    name: 'X01',
    rulesVersion: String(RULES_VERSION),
    configurationSchema: configurationSchema(engine),
    participantModes: ['INDIVIDUAL'],
    acceptedInputTypes: Object.keys(INPUT_SCHEMAS),
    botSupport: true,
    metrics: METRICS.map(([code, unit, description]) => ({ code, unit, description, rankable: RANKABLE.includes(code) })),
    inputSchemas: Object.fromEntries(Object.entries(INPUT_SCHEMAS).map(([type, schema]) => [type, bundledSchema(schema)])),
  };
}

const games = [x01Definition()];

export function listGames(): GameDefinition[] {
  return games;
}

export function getGameDefinition(code: string): GameDefinition | null {
  return games.find((game) => game.code === code) ?? null;
}
