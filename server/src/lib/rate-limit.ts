import { randomUUID } from 'node:crypto';
import type { RedisRelay } from './redis.js';

/** Allows `limit` hits per key in any rolling window of `windowMs`. */
export class SlidingWindow {
  private hits = new Map<string, number[]>();

  constructor(
    private limit: number,
    private windowMs: number,
    private now: () => number = Date.now,
  ) {}

  /** Counts a hit and returns 0, or returns how many ms to wait if the limit is reached. */
  hit(key: string): number {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return recent[0] + this.windowMs - now;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.forgetIdle(now);
    return 0;
  }

  /** Takes back the latest hit. */
  undo(key: string): void {
    this.hits.get(key)?.pop();
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  private forgetIdle(now: number): void {
    for (const [key, times] of this.hits) if ((times.at(-1) ?? 0) <= now - this.windowMs) this.hits.delete(key);
  }
}

// The same rolling window, kept in Redis. It runs as one step, so two servers can't both let the last hit through.
const SCRIPT = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local window = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then
  return redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2] + window - now
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return 0`;
const TIMEOUT_MS = 500;

export type SharedStore = Pick<RedisRelay, 'ready' | 'client'>;

/** One limit across every server. Without Redis, each server counts for itself. */
export class RateLimit {
  private local: SlidingWindow;

  constructor(
    private name: string,
    private limit: number,
    private windowMs: number,
    private store: SharedStore | null = null,
  ) {
    this.local = new SlidingWindow(limit, windowMs);
  }

  async hit(key: string): Promise<number> {
    const wait = this.local.hit(key); // first, so hammering never reaches Redis
    if (wait || !this.store?.ready) return wait;
    let timer: NodeJS.Timeout | undefined;
    try {
      const shared = Number(await Promise.race([
        this.store.client.eval(SCRIPT, { keys: [`${this.name}:${key}`], arguments: [String(this.limit), String(this.windowMs), randomUUID()] }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); }),
      ]));
      if (shared > 0) this.local.undo(key);
      return shared;
    } catch {
      return 0; // Redis is slow or away: this server's own count stands
    } finally {
      clearTimeout(timer);
    }
  }

  /** Forgets a key's hits, for example after the right password. */
  clear(key: string): void {
    this.local.clear(key);
    if (this.store?.ready) this.store.client.del(`${this.name}:${key}`).catch(() => {});
  }
}
