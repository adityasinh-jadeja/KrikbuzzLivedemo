import { EventEmitter } from 'node:events';
import type { InningsSummary } from '../ai/summary.js';
import type { ChatMessage } from '../fans/chat.js';
import type { LeaderboardEntry } from '../fans/predictions.js';
import type { BallMessage, Commentary } from '../match/messages.js';

/** Events that may also travel to the other servers. */
export interface SharedEvents {
  chat: [ChatMessage];
  /** An admin hid a chat message. */
  hidden: [{ matchId: string; id: number }];
  /** An admin banned a fan, or lifted the ban. */
  ban: [{ matchId: string; userId: string; banned: boolean }];
  commentary: [{ type: 'commentary'; matchId: string; lines: (Commentary & { seq: number })[] }];
  summary: [InningsSummary];
  /** Another server stored something new for this match: read it from the database. */
  changed: [{ matchId: string }];
  /** How many fans another server holds, by chat room. */
  presence: [{ server: string; matchId: string; rooms: Record<string, number> }];
  /** Someone used the match API on another server. */
  visit: [Record<string, never>];
  speed: [{ matchId: string; intervalMs: number }];
}

export interface BusEvents extends SharedEvents {
  /** The flag is false for a ball another server bowled. */
  ball: [ball: BallMessage, own?: boolean];
  cycle: [{ matchId: string; cycle: number }];
  leaderboard: [{ type: 'leaderboard'; matchId: string; current: LeaderboardEntry[]; all: LeaderboardEntry[] }];
  status: [{ matchId: string; paused: boolean }];
}

export type SharedName = keyof SharedEvents;
export type Send = (name: SharedName, payload: unknown) => void;

/** In-process events. With REDIS_URL set, RedisRelay also carries the shared ones between servers. */
export class Bus extends EventEmitter<BusEvents> {
  relay: Send | null = null;

  constructor() {
    super();
    this.setMaxListeners(0);
  }

  /** Tells the other servers only. */
  tell<K extends SharedName>(name: K, payload: SharedEvents[K][0]): void {
    this.relay?.(name, payload);
  }

  /** Tells this server and the others. */
  share<K extends SharedName>(name: K, payload: SharedEvents[K][0]): void {
    this.receive(name, payload);
    this.tell(name, payload);
  }

  receive(name: SharedName, payload: unknown): void {
    (this as EventEmitter).emit(name, payload);
  }
}
