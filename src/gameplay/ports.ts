// The clock and the id generator that Gameplay's use cases get as parameters (architecture: use cases without their
// own clock or randomness); the processes pass the system's.
import { randomUUID } from 'node:crypto';

export interface Ports {
  now(): string;
  newId(): string;
}

export const systemPorts: Ports = { now: () => new Date().toISOString(), newId: randomUUID };
