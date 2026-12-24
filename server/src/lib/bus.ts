import { EventEmitter } from 'node:events';
import type { InningsSummary } from '../ai/summary.js';
import type { ChatMessage } from '../fans/chat.js';
import type { LeaderboardEntry } from '../fans/predictions.js';
import type { BallMessage, Commentary } from '../match/messages.js';

/**
 * In-process event bus. With one instance this is all fan-out needs;
 * with REDIS_URL set (G1) a Redis-backed bus with the same shape replaces it.
 */
export interface BusEvents {
  ball: [BallMessage];
  cycle: [{ matchId: string; cycle: number }];
  leaderboard: [{ type: 'leaderboard'; matchId: string; current: LeaderboardEntry[]; all: LeaderboardEntry[] }];
  chat: [ChatMessage];
  commentary: [{ type: 'commentary'; matchId: string; lines: (Commentary & { seq: number })[] }];
  summary: [InningsSummary];
  status: [{ matchId: string; paused: boolean }];
}

export class Bus extends EventEmitter<BusEvents> {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
}
