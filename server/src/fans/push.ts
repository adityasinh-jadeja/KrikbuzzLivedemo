import { generateVAPIDKeys, sendNotification } from 'web-push';
import { winChance } from '../cricket/winChance.js';
import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { HttpError } from '../lib/http.js';
import type { BallMessage } from '../match/messages.js';
import type { MatchService } from '../match/service.js';

export interface Device { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushMessage { title: string; body: string }
interface Keys { publicKey: string; privateKey: string }
type Send = (to: Device, message: PushMessage, keys: Keys) => Promise<unknown>;

const AT_ONCE = 50;
const MOST_DEVICES = 5000;
const KEEP_SECONDS = 60; // a phone that was offline for longer has no use for an old wicket
const CONTACT = 'mailto:webpush@example.com'; // push services require a contact; kept generic so no one's details are sent

const SERVICES = /^(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)+push\.apple\.com|(?:[\w-]+\.)+notify\.windows\.com)$/;

/** The server posts to this address, so it must be a push service and never a machine of someone's choosing. */
export function isPushService(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const u = new URL(endpoint);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password && SERVICES.test(u.hostname);
}

const sendForReal: Send = (to, message, keys) =>
  sendNotification(to, JSON.stringify(message), {
    vapidDetails: { subject: CONTACT, ...keys }, TTL: KEEP_SECONDS, urgency: 'high', topic: 'match', timeout: 8000,
  });

const short = (team: string) => team.split(' ').at(-1)!;
const HOW: Record<string, string> = { bowled: 'bowled by', caught: 'caught off', lbw: 'lbw to', stumped: 'stumped off' };

export function wicketMessage(ball: BallMessage, oversPerInnings: number): PushMessage {
  const { runs, wickets, overs, target } = ball.score;
  const [full, part = 0] = overs.split('.').map(Number);
  const legalBalls = full * 6 + part;
  const chance = (r: number, w: number, balls: number) =>
    Math.min(99, Math.max(1, Math.round(winChance({ innings: ball.innings, runs: r, wickets: w, legalBalls: balls, target }, oversPerInnings) * 100)));
  const before = chance(runs - ball.runsBat - (ball.extras?.runs ?? 0), wickets - 1, legalBalls - (ball.isLegal ? 1 : 0));
  const how = HOW[ball.wicket!.type];
  return {
    title: `Wicket! ${short(ball.battingTeam)} ${runs}/${wickets}`,
    body: `${ball.wicket!.playerName}, ${how ? `${how} ${ball.bowler.name}` : 'run out'}. Win chance ${before}% to ${chance(runs, wickets, legalBalls)}%.`,
  };
}

/** Wicket alerts for the match being played now. They end with the match, because a new one starts every few minutes. */
export class PushService {
  private keys: Promise<Keys> | null = null;
  private work: Promise<void> = Promise.resolve();
  private lastWarning = 0;

  constructor(
    private db: Db,
    bus: Bus,
    private matches: MatchService,
    private send: Send = sendForReal,
  ) {
    bus.on('ball', (ball, own) => {
      if (own === false) return; // the server that bowled it sends the alerts
      const { result, oversPerInnings } = matches.summary(ball.matchId);
      if (result) {
        const { runs, wickets } = ball.score;
        const message = { title: result.text, body: `${short(ball.battingTeam)} finished on ${runs}/${wickets}. Wicket alerts are off. Open the match to turn them on for the next one.` };
        this.queue(async () => {
          await this.tellAll(ball, message);
          await this.forget(ball.matchId, ball.cycle + 1);
        });
      } else if (ball.wicket) this.queue(() => this.tellAll(ball, wicketMessage(ball, oversPerInnings)));
    });
    bus.on('cycle', ({ matchId, cycle }) => this.queue(() => this.forget(matchId, cycle)));
  }

  async publicKey(): Promise<string> {
    return (await this.loadKeys()).publicKey;
  }

  /** Returns the cycle (match number) the alerts are for. */
  async add(matchId: string, device: Device): Promise<number> {
    const cycle = this.matches.position(matchId).cycle + (this.matches.isFinished(matchId) ? 1 : 0);
    const { rowCount } = await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, cycle)
       SELECT $1, $2, $3, $4, $5 WHERE (SELECT count(*) FROM push_subscriptions) < ${MOST_DEVICES}
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = $2, auth = $3, match_id = $4, cycle = $5`,
      [device.endpoint, device.keys.p256dh, device.keys.auth, matchId, cycle],
    );
    if (!rowCount) throw new HttpError(503, 'full', 'Too many people have alerts on for this match. Try the next one');
    return cycle;
  }

  async remove(endpoint: string): Promise<void> {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  }

  /** Resolves when nothing is left to send. */
  async idle(): Promise<void> {
    let seen;
    do { seen = this.work; await seen; } while (seen !== this.work);
  }

  /** One job after another, in the background, so balls never wait and alerts stay in order. */
  private queue(job: () => Promise<void>): void {
    this.work = this.work.then(job).catch((err) => this.warn(err));
  }

  private async forget(matchId: string, before: number): Promise<void> {
    await this.db.query('DELETE FROM push_subscriptions WHERE match_id = $1 AND cycle < $2', [matchId, before]);
  }

  private async tellAll(ball: BallMessage, message: PushMessage): Promise<void> {
    const { rows } = await this.db.query<{ endpoint: string; p256dh: string; auth: string }>(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1 AND cycle = $2',
      [ball.matchId, ball.cycle],
    );
    if (!rows.length) return;
    const keys = await this.loadKeys();
    const gone: string[] = [];
    const next = rows.values();
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, async () => {
      for (const { endpoint, p256dh, auth } of next) {
        try {
          await this.send({ endpoint, keys: { p256dh, auth } }, message, keys);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) gone.push(endpoint); // the fan turned notifications off in the browser
          else this.warn(err as Error);
        }
      }
    }));
    if (gone.length) await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = ANY($1)', [gone]);
  }

  private loadKeys(): Promise<Keys> {
    this.keys ??= (async () => {
      const fresh = generateVAPIDKeys();
      await this.db.query('INSERT INTO push_keys (public_key, private_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [fresh.publicKey, fresh.privateKey]);
      const { rows } = await this.db.query<Keys>('SELECT public_key AS "publicKey", private_key AS "privateKey" FROM push_keys');
      return rows[0];
    })().catch((err) => { this.keys = null; throw err; });
    return this.keys;
  }

  private warn(err: Error & { statusCode?: number }): void {
    if (Date.now() - this.lastWarning < 30_000) return;
    this.lastWarning = Date.now();
    console.warn('[push] some alerts were not sent:', err.statusCode ?? '', err.message);
  }
}
