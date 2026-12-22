import { EventEmitter } from 'node:events';
import type { BallMessage } from '../match/messages.js';

/**
 * In-process event bus. With one instance this is all fan-out needs;
 * with REDIS_URL set (G1) a Redis-backed bus with the same shape replaces it.
 */
export interface BusEvents {
  ball: [BallMessage];
  cycle: [{ matchId: string; cycle: number }];
  status: [{ matchId: string; paused: boolean }];
}

export class Bus extends EventEmitter<BusEvents> {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
}
