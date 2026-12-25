import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AskService } from '../src/ai/ask.js';
import { CommentaryService } from '../src/ai/commentary.js';
import { SummaryService } from '../src/ai/summary.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Delivery } from '../src/cricket/engine.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { DEMO_MATCH, seed } from '../src/db/seed.js';
import { ChatService } from '../src/fans/chat.js';
import { localModerator } from '../src/fans/moderation.js';
import { PredictionService } from '../src/fans/predictions.js';
import { PushService, type PushMessage } from '../src/fans/push.js';
import { Bus } from '../src/lib/bus.js';
import { MatchService } from '../src/match/service.js';

const SCHEMA = 'test_push';
const ID = DEMO_MATCH.id;
const dot: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null };
const out: Delivery = { ...dot, wicketType: 'bowled' };
let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

describe.skipIf(!hasDb)('wicket notifications', () => {
  const config = hasDb ? loadConfig({ APP_ENV: 'test', DB_SCHEMA: SCHEMA, ADMIN_EMAIL: '', ADMIN_PASSWORD: '', SIM_OVERS: '1' }) : (undefined as never);
  let db: Db;
  let bus: Bus;
  let matches: MatchService;
  let push: PushService;
  let app: ReturnType<typeof createApp>;
  let sent: { to: string; message: PushMessage }[];
  let answer: (to: string) => Promise<void>;

  const phone = (n: number | string, host = 'fcm.googleapis.com') => ({
    endpoint: `https://${host}/fcm/send/device-${n}`,
    keys: { p256dh: `B${'a'.repeat(86)}`, auth: 'b'.repeat(22) },
  });
  const on = (body: object) => request(app).post(`/api/matches/${ID}/notifications`).send(body);
  const bowl = async (...ds: Delivery[]) => { for (const d of ds) await matches.recordDelivery(ID, d); await push.idle(); };
  const saved = async () => (await db.query('SELECT endpoint, cycle FROM push_subscriptions ORDER BY endpoint')).rows;

  beforeAll(async () => {
    db = createPool(config);
    await runMigrations(db, SCHEMA);
  });
  beforeEach(async () => {
    await db.query(`TRUNCATE ${SCHEMA}.matches, ${SCHEMA}.users CASCADE`);
    await seed(db, config);
    bus = new Bus();
    matches = new MatchService(db, bus, 3);
    await matches.load(ID);
    sent = [];
    answer = async () => {};
    push = new PushService(db, bus, matches, async (to, message) => { await answer(to.endpoint); sent.push({ to: to.endpoint.split('-').at(-1)!, message }); });
    app = createApp({
      config, db, matches, simulators: new Map(), push, predictions: new PredictionService(db, matches, bus), chat: new ChatService(db, bus, localModerator),
      ai: { ask: new AskService(null), commentary: new CommentaryService(db, matches, bus, null, () => 0), summaries: new SummaryService(db, matches, bus, null, () => false) },
    });
  });
  afterAll(() => db?.end());

  it('tells every subscribed fan about a wicket, with the score and the win chance', async () => {
    expect((await on(phone(1))).status).toBe(201);
    await on(phone(2));
    await bowl(dot);
    expect(sent).toEqual([]);
    await bowl(out);
    expect(sent.map((s) => s.to).sort()).toEqual(['1', '2']);
    const { title, body } = sent[0].message;
    expect(title).toBe('Wicket! Blasters 0/1');
    expect(body).toMatch(/^Arjun Rao, bowled by [A-Z][a-z]+ [A-Z][a-z]+\. Win chance \d+% to \d+%\.$/);
    const [before, after] = body.match(/\d+(?=%)/g)!.map(Number);
    expect(after).toBeLessThan(before);
  });

  it('stops when the match ends, after sending the result', async () => {
    await on(phone(1));
    await bowl(...Array(6).fill(dot), { ...dot, runsBat: 1 });
    expect(sent.map((s) => s.message.title)).toEqual(['Kolkata Comets won by 10 wickets']);
    expect(sent[0].message.body).toMatch(/alerts are off/);
    expect(await saved()).toEqual([]);
  });

  it('covers the next match when asked between matches, and only that one', async () => {
    await bowl(...Array(6).fill(dot), { ...dot, runsBat: 1 });
    const { body } = await on(phone(1));
    const next = await matches.startNextCycle(ID);
    await push.idle();
    expect(body.cycle).toBe(next);
    await bowl(out);
    expect(sent).toHaveLength(1);
    await matches.startNextCycle(ID).catch(() => {}); // an admin starts a new match early
    await push.idle();
    expect(await saved()).toEqual([]);
  });

  it('sends once per device, and not after turning alerts off', async () => {
    await on(phone(1));
    await on(phone(1));
    await bowl(out);
    expect(sent).toHaveLength(1);
    expect((await request(app).post(`/api/matches/${ID}/notifications/stop`).send({ endpoint: phone(1).endpoint })).status).toBe(200);
    await bowl(out);
    expect(sent).toHaveLength(1);
  });

  it('leaves a ball bowled by another server to that server', async () => {
    await on(phone(1));
    const other = new MatchService(db, new Bus(), 3);
    await other.load(ID);
    await other.recordDelivery(ID, out);
    await matches.sync(ID);
    await push.idle();
    expect(sent).toEqual([]);
  });

  it('forgets a device that is gone, and keeps one that only failed this time', async () => {
    await Promise.all([1, 2, 3].map((n) => on(phone(n))));
    answer = async (to) => {
      if (to.endsWith('1')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      if (to.endsWith('2')) throw Object.assign(new Error('busy'), { statusCode: 503 });
    };
    await bowl(out);
    expect(sent.map((s) => s.to)).toEqual(['3']);
    expect((await saved()).map((r) => r.endpoint.at(-1))).toEqual(['2', '3']);
  });

  it('never slows the match down', async () => {
    await on(phone(1));
    let release!: () => void;
    answer = () => new Promise((r) => { release = r; });
    await matches.recordDelivery(ID, out);
    await matches.recordDelivery(ID, dot); // would hang if balls waited for notifications
    await expect.poll(() => !!release).toBe(true);
    release();
    await push.idle();
    expect(sent).toHaveLength(1);
  });

  it('only accepts addresses of real push services', async () => {
    for (const host of ['updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-sg2p.notify.windows.com']) expect((await on(phone(1, host))).status).toBe(201);
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://169.254.169.254/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'nope']) {
      expect((await on({ ...phone(1), endpoint })).status, endpoint).toBe(400);
    }
    expect((await on({ endpoint: phone(1).endpoint, keys: { p256dh: 'short', auth: 'x' } })).status).toBe(400);
  });

  it('gives every server the same public key and never the private one', async () => {
    const other = new PushService(db, new Bus(), matches, async () => {});
    const { body } = await request(app).get('/api/push-key');
    expect(body).toEqual({ publicKey: await other.publicKey() });
    expect(Buffer.from(body.publicKey, 'base64url')).toHaveLength(65);
  });
});
