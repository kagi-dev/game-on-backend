// The publisher's Client access destination (BE-41): a game's records to Client access's internal feed route; any
// answer other than 2xx, or no answer, is a failed delivery that the publisher tries again.
import type { Destination } from './publisher.ts';

const TIMEOUT_MS = 5000;

export function clientAccessDestination(url: string): Destination {
  return {
    name: 'client-access',
    async deliver(gameId, records) {
      const answer = await fetch(`${url}/internal/feed/${encodeURIComponent(gameId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!answer.ok) throw new Error(`Client access answered ${answer.status}`);
    },
  };
}
