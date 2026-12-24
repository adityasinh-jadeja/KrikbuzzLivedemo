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
import { ChatService, type ChatMessage } from '../src/fans/chat.js';
import { localModerator } from '../src/fans/moderation.js';
import { PredictionService } from '../src/fans/predictions.js';
import { Bus, type BusEvents } from '../src/lib/bus.js';
import { MatchService } from '../src/match/service.js';

// Needs a database. Runs in its own schema, so it never touches the live match.
const SCHEMA = 'test_fans';
const ID = DEMO_MATCH.id;
const dot: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null };
const runs = (n: number): Delivery => ({ ...dot, runsBat: n });

let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

describe.skipIf(!hasDb)('predictions and chat API', () => {
  const config = hasDb
    ? loadConfig({ APP_ENV: 'test', DB_SCHEMA: SCHEMA, ADMIN_EMAIL: '', ADMIN_PASSWORD: '', SIM_OVERS: '2' })
    : (undefined as never);
  let db: Db;
  let matches: MatchService;
  let bus: Bus;
  let app: ReturnType<typeof createApp>;

  const fan = async (name: string) => {
    const res = await request(app).post('/api/auth/signup').send({ email: `${name}@example.com`, password: 'password-1', name });
    const auth = { Authorization: `Bearer ${res.body.token}` };
    return {
      id: res.body.user.id as string,
      predict: (innings: unknown, over: unknown, bucket: unknown) =>
        request(app).post(`/api/matches/${ID}/predictions`).set(auth).send({ innings, over, bucket }),
      mine: () => request(app).get(`/api/matches/${ID}/predictions`).set(auth),
      say: (text: unknown) => request(app).post(`/api/matches/${ID}/chat`).set(auth).send({ text }),
    };
  };
  const bowl = async (...ds: Delivery[]) => { for (const d of ds) await matches.recordDelivery(ID, d); };
  const board = async (q = '') => (await request(app).get(`/api/matches/${ID}/leaderboard${q}`)).body.leaderboard;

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
    app = createApp({
      config, db, matches, simulators: new Map(),
      predictions: new PredictionService(db, matches, bus),
      chat: new ChatService(db, bus, localModerator),
      ai: {
        ask: new AskService(null),
        commentary: new CommentaryService(db, matches, new Bus(), null, () => 0),
        summaries: new SummaryService(db, matches, new Bus(), null, () => false),
      },
    });
  });
  afterAll(() => db?.end());

  it('scores an over 10, 3 and 0, and sends the live leaderboard', async () => {
    const [ann, bob, cat] = await Promise.all([fan('ann'), fan('bob'), fan('cat')]);
    const sent: BusEvents['leaderboard'][0][] = [];
    bus.on('leaderboard', (m) => sent.push(m));
    expect((await ann.predict(1, 1, '6-10')).status).toBe(201);
    await Promise.all([bob.predict(1, 1, '0-5'), cat.predict(1, 1, '11+')]);
    // 4 + wide + 1 = 6 runs: extras count
    await bowl(runs(4), { ...dot, extrasType: 'wide', extrasRuns: 1 }, runs(1), dot, dot, dot);
    expect((await ann.mine()).body.predictions[0].points).toBeNull();
    await bowl(dot);
    expect(await board()).toMatchObject([
      { rank: 1, name: 'ann', userId: ann.id, points: 10, exact: 1, predictions: 1 },
      { rank: 2, name: 'bob', points: 3 },
      { rank: 2, name: 'cat', points: 3 },
    ]);
    await expect.poll(() => sent.length, { timeout: 5000 }).toBe(1);
    expect(sent[0].current[0].name).toBe('ann');
    expect((await ann.mine()).body.predictions).toEqual([{ innings: 1, over: 1, bucket: '6-10', points: 10 }]);
  });

  it('refuses late, repeated and invalid predictions', async () => {
    const ann = await fan('ann');
    expect((await request(app).post(`/api/matches/${ID}/predictions`).send({ innings: 1, over: 1, bucket: '0-5' })).status).toBe(401);
    for (const [i, o, b] of [[3, 1, '0-5'], [1, 0, '0-5'], [1, 1, '5-9'], [1, 3, '0-5'], ['1', 1, '0-5']]) {
      expect((await ann.predict(i, o, b)).status).toBe(400);
    }
    await bowl({ ...dot, extrasType: 'wide', extrasRuns: 1 });
    expect((await ann.predict(1, 1, '0-5')).body.error).toBe('over_locked');
    expect((await ann.predict(1, 2, '0-5')).status).toBe(201);
    const again = await ann.predict(1, 2, '11+');
    expect([again.status, again.body.error]).toEqual([409, 'already_predicted']);
    expect((await ann.predict(2, 1, '11+')).status).toBe(201);
  });

  it('refuses a prediction sent while the first ball of its over is being saved', async () => {
    const ann = await fan('ann');
    // Another instance has written the ball but not committed it, so this one can't know yet.
    let commit!: () => void;
    const gate = new Promise<void>((r) => { commit = r; });
    let written!: () => void;
    const atCommit = new Promise<void>((r) => { written = r; });
    const slowDb = {
      query: db.query.bind(db),
      connect: async () => {
        const c = await db.connect();
        return {
          release: () => c.release(),
          query: async (sql: string, params?: unknown[]) => {
            if (sql === 'COMMIT') { written(); await gate; }
            return c.query(sql, params);
          },
        };
      },
    } as unknown as Db;
    const other = new MatchService(slowDb, new Bus(), 3);
    await other.load(ID);
    const ball = other.recordDelivery(ID, dot);
    await atCommit;
    const reply = ann.predict(1, 1, '0-5').then((r) => r); // .then sends it now
    await new Promise((r) => setTimeout(r, 1000));
    commit();
    await ball;
    expect((await reply).body.error).toBe('over_locked');
    expect((await db.query('SELECT 1 FROM predictions')).rowCount).toBe(0);
  });

  it('settles an over cut short, and keeps points into the next match', async () => {
    const ann = await fan('ann');
    await ann.predict(1, 2, '0-5');
    await ann.predict(2, 1, '11+');
    await bowl(...Array(6).fill(dot), ...Array(10).fill({ ...dot, wicketType: 'bowled' }).slice(0, 6)); // innings 1: 0 all through
    await bowl(runs(1)); // target reached: over 1 of innings 2 ends after one ball, on 1 run
    expect(matches.isFinished(ID)).toBe(true);
    expect((await ann.mine()).body.predictions.map((p: { points: number }) => p.points)).toEqual([10, 0]);
    await matches.startNextCycle(ID);
    expect(await board('?scope=current')).toEqual([]);
    expect(await board()).toMatchObject([{ name: 'ann', points: 10, exact: 1, predictions: 2 }]);
  });

  it('shares good messages, blocks bad ones with 422, and limits to 5 in 10 seconds', async () => {
    const [ann, bob] = await Promise.all([fan('ann'), fan('bob')]);
    const heard: ChatMessage[] = [];
    bus.on('chat', (m) => heard.push(m));
    expect((await request(app).post(`/api/matches/${ID}/chat`).send({ text: 'hi' })).status).toBe(401);
    expect((await ann.say('   ')).status).toBe(400);
    expect((await ann.say('x'.repeat(301))).status).toBe(400);
    const ok = await ann.say('  What a\n shot!  ');
    expect([ok.status, ok.body.message.text]).toEqual([201, 'What a shot!']);
    const bad = await ann.say('fuck off');
    expect([bad.status, bad.body.error]).toEqual([422, 'message_blocked']);
    for (let i = 0; i < 3; i++) expect((await ann.say(`msg ${i}`)).status).toBe(201);
    const limited = await ann.say('one too many');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await bob.say('still fine for me')).status).toBe(201);
    const { messages } = (await request(app).get(`/api/matches/${ID}/chat`)).body;
    expect(messages.map((m: ChatMessage) => m.text)).toEqual(['What a shot!', 'msg 0', 'msg 1', 'msg 2', 'still fine for me']);
    expect(heard).toEqual(messages);
  });
});
