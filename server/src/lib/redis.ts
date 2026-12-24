import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import type { Bus, SharedName } from './bus.js';

const GROUP_MS = 100; // everything but ball news is sent in groups, to stay far below the free plan's 100 operations a second
const KEEP = 200; // unsent events kept while Redis is away

const NAMES = new Set<string>(['chat', 'hidden', 'ban', 'commentary', 'summary', 'changed', 'presence', 'visit', 'speed'] satisfies SharedName[]);
type Envelope = { from: string; events: [SharedName, unknown][] };

/**
 * Carries shared events between servers over Redis pub/sub.
 *
 * Redis stores nothing here and nothing depends on it: balls and chat are saved in Postgres
 * first, so a server that misses a message reads it from there. The match keeps running with
 * Redis down, and connecting never holds up the start of the server.
 */
export class RedisRelay {
  readonly client;
  private subscriber;
  private id = randomUUID();
  private waiting: Envelope['events'] = [];
  private timer: NodeJS.Timeout | null = null;
  private subscribed = false;
  private closed = false;
  private lastWarning = 0;

  constructor(
    url: string,
    private channel: string,
    private bus: Bus,
    private onReady: () => void,
  ) {
    this.client = createClient({
      url,
      disableOfflineQueue: true, // fail at once while Redis is away instead of piling up
      pingInterval: 30_000,
      socket: { connectTimeout: 5000, reconnectStrategy: (tries) => Math.min(5000, 200 * 2 ** Math.min(tries, 5)) + Math.random() * 200 },
    });
    this.subscriber = this.client.duplicate();
    for (const c of [this.client, this.subscriber]) c.on('error', (err) => this.warn(err));
    this.client.on('ready', () => this.flush());
    this.subscriber.on('ready', () => { if (this.subscribed) this.onReady(); }); // it subscribes again by itself
    bus.relay = (name, payload) => this.send(name, payload);
    void this.start();
  }

  /** True while messages flow both ways. */
  get ready(): boolean {
    return this.subscribed && this.client.isReady && this.subscriber.isReady;
  }

  private async start(): Promise<void> {
    while (!this.closed && !this.subscribed) {
      try {
        await Promise.all([this.client, this.subscriber].map((c) => (c.isOpen ? undefined : c.connect())));
        await this.subscriber.subscribe(this.channel, (text) => this.receive(text));
        this.subscribed = true;
        console.log('[redis] connected: sharing live updates with other servers');
        this.onReady();
      } catch (err) {
        this.warn(err as Error);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private send(name: SharedName, payload: unknown): void {
    this.waiting.push([name, payload]);
    if (this.waiting.length > KEEP) this.waiting.shift();
    if (name === 'changed') this.flush(); // balls don't wait for the group
    else this.timer ??= setTimeout(() => this.flush(), GROUP_MS);
  }

  private flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.waiting.length || !this.client.isReady) return Promise.resolve(); // sent once Redis is back
    const events = this.waiting.splice(0);
    return this.client.publish(this.channel, JSON.stringify({ from: this.id, events } satisfies Envelope)).then(
      () => {},
      (err: Error) => {
        // Receiving an event twice is harmless, so unsure ones are sent again.
        this.waiting = [...events, ...this.waiting].slice(-KEEP);
        this.warn(err);
      },
    );
  }

  private receive(text: string): void {
    try {
      const { from, events } = JSON.parse(text) as Envelope;
      if (from === this.id) return;
      for (const [name, payload] of events) if (NAMES.has(name)) this.bus.receive(name, payload);
    } catch (err) {
      console.error('[redis] unreadable message:', (err as Error).message);
    }
  }

  private warn(err: Error & { code?: string }): void {
    if (this.closed || Date.now() - this.lastWarning < 30_000) return;
    this.lastWarning = Date.now();
    console.warn('[redis] unavailable, carrying on without it:', err.code ?? err.message);
  }

  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
    this.bus.relay = null;
    for (const c of [this.client, this.subscriber]) if (c.isOpen) c.destroy();
  }
}
