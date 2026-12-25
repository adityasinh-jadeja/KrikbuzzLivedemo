import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AskService } from '../src/ai/ask.js';
import { CommentaryService } from '../src/ai/commentary.js';
import { SummaryService } from '../src/ai/summary.js';
import { createApp } from '../src/app.js';
import { signToken } from '../src/auth/tokens.js';
import { loadConfig } from '../src/config.js';
import type { Delivery } from '../src/cricket/engine.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { DEMO_MATCH, seed } from '../src/db/seed.js';
import { ChatService, type ChatMessage } from '../src/fans/chat.js';
import { localModerator } from '../src/fans/moderation.js';
import { PushService } from '../src/fans/push.js';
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
      auth,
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
      config, db, matches, simulators: new Map(), push: new PushService(db, bus, matches, async () => {}),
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

  describe('admin moderation', () => {
    const chatTexts = async () => (await request(app).get(`/api/matches/${ID}/chat`)).body.messages.map((m: ChatMessage) => m.text);
    const admin = async () => {
      const { rows } = await db.query(`INSERT INTO users (email, password_hash, name, role) VALUES ('boss@example.com', 'x', 'Boss', 'admin') RETURNING id`);
      const auth = { Authorization: `Bearer ${signToken({ id: rows[0].id, email: 'boss@example.com', name: 'Boss', role: 'admin' }, config.JWT_SECRET, 'x')}` };
      return {
        id: rows[0].id as string,
        hide: (id: unknown) => request(app).post(`/api/matches/${ID}/chat/${id}/hide`).set(auth),
        ban: (userId: unknown, banned: unknown = true) => request(app).post(`/api/matches/${ID}/bans`).set(auth).send({ userId, banned }),
        bans: async () => (await request(app).get(`/api/matches/${ID}/bans`).set(auth)).body.bans,
      };
    };

    it('is refused to visitors and fans', async () => {
      const ann = await fan('ann');
      const { id } = (await ann.say('hello')).body.message;
      for (const [auth, status] of [[{}, 401], [ann.auth, 403]] as const) {
        expect((await request(app).post(`/api/matches/${ID}/chat/${id}/hide`).set(auth)).status).toBe(status);
        expect((await request(app).post(`/api/matches/${ID}/bans`).set(auth).send({ userId: ann.id, banned: true })).status).toBe(status);
        expect((await request(app).get(`/api/matches/${ID}/bans`).set(auth)).status).toBe(status);
      }
      expect(await chatTexts()).toEqual(['hello']);
    });

    it('hides one message for everyone', async () => {
      const [boss, ann] = await Promise.all([admin(), fan('ann')]);
      const heard: unknown[] = [];
      bus.on('hidden', (m) => heard.push(m));
      const { id } = (await ann.say('first')).body.message;
      await ann.say('second');
      expect((await boss.hide(id)).status).toBe(200);
      expect((await boss.hide(id)).status).toBe(200); // pressing it twice is fine
      expect(await chatTexts()).toEqual(['second']);
      expect(heard[0]).toEqual({ matchId: ID, id });
      expect((await boss.hide(999999)).status).toBe(404);
      expect((await boss.hide('abc')).status).toBe(400);
      expect((await ann.say('third')).status).toBe(201);
    });

    it('bans a fan from chat, predictions and the leaderboard, and can undo it', async () => {
      const [boss, ann, bob] = await Promise.all([admin(), fan('ann'), fan('bob')]);
      await Promise.all([ann.predict(1, 1, '0-5'), bob.predict(1, 1, '0-5'), ann.say('from ann')]);
      await bob.say('from bob');
      await bowl(...Array(6).fill(dot));
      expect((await boss.ban(ann.id)).status).toBe(200);
      const said = await ann.say('let me in');
      expect([said.status, said.body.error]).toEqual([403, 'banned']);
      expect((await ann.predict(1, 2, '0-5')).body.error).toBe('banned');
      expect(await chatTexts()).toEqual(['from bob']);
      expect((await board()).map((r: { name: string }) => r.name)).toEqual(['bob']);
      expect(await boss.bans()).toEqual([{ userId: ann.id, name: 'ann' }]);

      expect((await boss.ban(ann.id, false)).status).toBe(200);
      expect(await boss.bans()).toEqual([]);
      expect(await chatTexts()).toEqual(['from ann', 'from bob']);
      expect((await board()).length).toBe(2);
      expect((await ann.say('thanks')).status).toBe(201);
    });

    it('stops a message that was still being checked when the ban came', async () => {
      const [boss, ann] = await Promise.all([admin(), fan('ann')]);
      let allow!: () => void;
      const gate = new Promise<void>((r) => { allow = r; });
      let checking!: () => void;
      const started = new Promise<void>((r) => { checking = r; });
      const slow = new ChatService(db, bus, async () => { checking(); await gate; return { ok: true }; });
      const posting = slow.post(ID, { id: ann.id, email: '', name: 'ann', role: 'fan' }, 'too late').then(() => 'posted', (e) => e.code);
      await started;
      await boss.ban(ann.id);
      allow();
      expect(await posting).toBe('banned');
    });

    it('never bans an admin, and says when there is no such user', async () => {
      const boss = await admin();
      expect((await boss.ban(boss.id)).status).toBe(400);
      expect((await boss.ban('6bf6099d-4d16-4f7f-95b2-f1a677603bfd')).status).toBe(404);
      expect((await boss.ban('not-an-id')).status).toBe(400);
    });
  });
});
