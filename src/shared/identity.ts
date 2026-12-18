// The identity port (BE-05): a bearer token resolves to a user, or to null when it is not valid.
// Adapters: the development list (src/access/dev-identity.ts) and the Dartshopper login (WU36).
export interface Identity {
  resolve(token: string): Promise<{ userId: string } | null>;
}
