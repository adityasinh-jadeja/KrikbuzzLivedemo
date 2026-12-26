import type { Ball, CommentaryLine, FanEvent } from './api.js';

export type Connection = 'connecting' | 'live' | 'reconnecting';

const SILENCE_MS = 20_000; // balls come every few seconds, so this long without one is suspicious
const MAX_BACKOFF_MS = 10_000;

interface Options {
  matchId: string;
  since: number;
  onBalls: (balls: Ball[]) => void;
  onConnection: (state: Connection) => void;
  onPaused: (paused: boolean) => void;
  /** Which chat room this fan is in. It can change after a reconnect. */
  onRoom?: (room: number) => void;
  /** Commentary, which follows its ball by a few seconds. */
  onCommentary?: (lines: CommentaryLine[]) => void;
  /** Chat messages, leaderboard updates and innings reports. */
  onEvent?: (event: FanEvent) => void;
  /** The server's history is behind ours, so what we hold is no longer valid. */
  onReset: () => void;
  url?: string;
}

/**
 * Keeps one WebSocket open and hands over every ball once, in order.
 * It remembers the last seq it saw; after a drop it reconnects with that seq
 * and the server replays whatever was missed.
 */
export class LiveFeed {
  private ws: WebSocket | null = null;
  private last: number;
  private lastCycle: number | null = null;
  private room = 1;
  private attempts = 0;
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private silenceTimer?: ReturnType<typeof setTimeout>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private buffer: Ball[] = [];

  constructor(private o: Options) {
    this.last = o.since;
    this.connect();
  }

  /** Try again now, for example when the phone comes back online. */
  wake = (): void => {
    if (!this.stopped && !this.ws) this.connect();
  };

  /** The phone says it has no signal. Without this, a dead connection can look alive for 20 seconds. */
  lost(): void {
    if (!this.stopped && this.ws) this.retry();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.flushTimer);
    this.drop();
  }

  private connect(): void {
    clearTimeout(this.retryTimer);
    this.o.onConnection(this.attempts ? 'reconnecting' : 'connecting');
    const base = this.o.url ?? location.origin.replace(/^http/, 'ws');
    const ws = new WebSocket(`${base}/ws?matchId=${encodeURIComponent(this.o.matchId)}&since=${this.last}&room=${this.room}`);
    this.ws = ws;
    this.watchSilence();
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this.watchSilence();
      this.receive(JSON.parse(String(e.data)));
    };
    ws.onclose = () => {
      if (ws === this.ws) this.retry();
    };
  }

  private receive(msg: { type: string; lastSeq?: number; paused?: boolean } | Ball): void {
    if (msg.type === 'welcome' || msg.type === 'status') this.o.onPaused(!!(msg as { paused?: boolean }).paused);
    if (msg.type === 'welcome') {
      if ((msg as { lastSeq: number }).lastSeq < this.last) {
        this.stop();
        this.o.onReset();
        return;
      }
      this.attempts = 0;
      this.room = (msg as { room?: number }).room ?? 1;
      this.o.onRoom?.(this.room);
      this.o.onConnection('live');
    }
    if (msg.type === 'commentary') {
      const { lines } = msg as unknown as { lines: CommentaryLine[] };
      for (const { seq, text, source } of lines) {
        const held = this.buffer.find((b) => b.seq === seq);
        if (held) held.commentary = { text, source };
      }
      this.o.onCommentary?.(lines);
    }
    if (msg.type === 'chat' || msg.type === 'chats' || msg.type === 'chat_removed' || msg.type === 'leaderboard' || msg.type === 'summary') this.o.onEvent?.(msg as unknown as FanEvent);
    if (msg.type !== 'ball') return;
    const ball = msg as Ball;
    if (ball.seq <= this.last) return;
    // Never show an innings with a hole in it: ask again from the last good ball.
    // (Very old matches are pruned, so a jump into a newer match is fine.)
    if (ball.seq !== this.last + 1 && ball.cycle === this.lastCycle) {
      this.retry();
      return;
    }
    this.last = ball.seq;
    this.lastCycle = ball.cycle;
    this.buffer.push(ball);
    // A replay arrives as hundreds of messages; hand them over together.
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      this.o.onBalls(this.buffer.splice(0));
    }, 30);
  }

  private retry(): void {
    this.drop();
    this.o.onConnection('reconnecting');
    // Jitter stops every fan reconnecting at the same instant after a restart.
    const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private drop(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.silenceTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private watchSilence(): void {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.retry(), SILENCE_MS);
  }
}
