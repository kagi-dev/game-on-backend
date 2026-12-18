// The development identity adapter (BE-05): only the tokens in DEV_TOKENS, pairs token:userId separated by commas.
import type { Identity } from '../shared/identity.ts';

export function devIdentity(devTokens: string): Identity {
  const users = new Map<string, string>();
  for (const pair of devTokens.split(',')) {
    const [token, userId] = pair.trim().split(':');
    if (token && userId) users.set(token, userId);
  }
  return {
    resolve: async (token) => (users.has(token) ? { userId: users.get(token)! } : null),
  };
}
