// Configuration of the new services, from environment variables only (BE-01, BE-19).
// The entry point passes its environment; nothing else reads process.env.
export interface Config {
  port: number;
  databaseUrl: string;
  pgSslMode: string;
  awsEndpointUrl: string | undefined;
  awsRegion: string;
  gameplayQueueUrl: string;
  objectsBucket: string;
  // Client access only: where Gameplay's internal interface is, and which identity adapter checks tokens (BE-05).
  gameplayInternalUrl: string | undefined;
  identityMode: string | undefined;
  devTokens: string;
  commandDeadlineMs: number;
  // Gameplay's worker only: where Client access takes the publisher's records (BE-41); without it, no publisher.
  clientAccessInternalUrl: string | undefined;
}

export const SERVICES = ['access', 'gameplay', 'scoring', 'reporting'] as const;
export type Service = (typeof SERVICES)[number];

// The database initializer's settings (BE-15). The four role passwords are checked first, so a missing one stops
// the initializer before it connects; the message names the variables, never a value.
export function loadDbInitConfig(env: Record<string, string | undefined>): { adminUrl: string; pgSslMode: string; passwords: Record<Service, string> } {
  const passwords = servicePasswords(env);
  if (!env.DB_ADMIN_URL) throw new Error('missing environment variable DB_ADMIN_URL');
  return { adminUrl: env.DB_ADMIN_URL, pgSslMode: env.PGSSLMODE ?? 'require', passwords };
}

export function servicePasswords(env: Record<string, string | undefined>): Record<Service, string> {
  const name = (service: Service) => `DB_PASSWORD_${service.toUpperCase()}`;
  const missing = SERVICES.map(name).filter((variable) => !env[variable]);
  if (missing.length > 0) throw new Error(`missing environment variable ${missing.join(', ')}`);
  return Object.fromEntries(SERVICES.map((service) => [service, env[name(service)]!])) as Record<Service, string>;
}

// TLS to PostgreSQL follows PGSSLMODE: off with 'disable', certificate checked with 'verify-ca' or 'verify-full'.
export function pgSsl(mode: string): false | { rejectUnauthorized: boolean } {
  return mode === 'disable' ? false : { rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full' };
}

// The processing deadline of a command after its admission (BE-31, open point A3): 15 seconds unless set.
function deadlineMs(value = '15000'): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error('COMMAND_DEADLINE_MS must be a positive whole number of milliseconds');
  return Number(value);
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`missing environment variable ${name}`);
    return value;
  };
  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    pgSslMode: env.PGSSLMODE ?? 'require',
    awsEndpointUrl: env.AWS_ENDPOINT_URL || undefined,
    awsRegion: required('AWS_REGION'),
    gameplayQueueUrl: required('GAMEPLAY_QUEUE_URL'),
    objectsBucket: required('OBJECTS_BUCKET'),
    gameplayInternalUrl: env.GAMEPLAY_INTERNAL_URL || undefined,
    identityMode: env.IDENTITY_MODE || undefined,
    devTokens: env.DEV_TOKENS ?? '',
    commandDeadlineMs: deadlineMs(env.COMMAND_DEADLINE_MS),
    clientAccessInternalUrl: env.CLIENT_ACCESS_INTERNAL_URL || undefined,
  };
}
