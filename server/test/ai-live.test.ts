import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AskService } from '../src/ai/ask.js';
import { AiUnavailable, type AiRequest, type Llm } from '../src/ai/client.js';
import { CommentaryService } from '../src/ai/commentary.js';
import { SummaryService } from '../src/ai/summary.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Delivery } from '../src/cricket/engine.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { DEMO_MATCH, seed } from '../src/db/seed.js';
import { ChatService } from '../src/fans/chat.js';
import { aiModerator } from '../src/fans/moderation.js';
import { PushService } from '../src/fans/push.js';
import { PredictionService } from '../src/fans/predictions.js';
import { Bus, type BusEvents } from '../src/lib/bus.js';
import { MatchService } from '../src/match/service.js';

// Needs a database. Runs in its own schema, with a fake AI, so it uses no quota.
const SCHEMA = 'test_ai';
const ID = DEMO_MATCH.id;
const dot: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null };
const runs = (n: number): Delivery => ({ ...dot, runsBat: n });

let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

describe.skipIf(!hasDb)('AI features against the database', () => {
  const config = hasDb
    ? loadConfig({ APP_ENV: 'test', DB_SCHEMA: SCHEMA, ADMIN_EMAIL: '', ADMIN_PASSWORD: '', SIM_OVERS: '1' })
    : (undefined as never);
  let db: Db;
  let bus: Bus;
  let matches: MatchService;
  let commentary: CommentaryService;
  let app: ReturnType<typeof createApp>;
  let answer: (r: AiRequest) => Promise<unknown>;
  let watching: number;
  const llm: Llm = { json: (r) => answer(r) };

  const heard = <K extends 'commentary' | 'summary'>(key: K) => {
    const got: BusEvents[K][0][] = [];
    bus.on(key, ((m: BusEvents[K][0]) => got.push(m)) as never);
    return got;
  };
  const seqsIn = (prompt: string) => [...prompt.matchAll(/seq (\d+)/g)].map((x) => Number(x[1]));

  beforeAll(async () => {
    db = createPool(config);
    await runMigrations(db, SCHEMA);
  });
  beforeEach(async () => {
    await db.query(`TRUNCATE ${SCHEMA}.matches, ${SCHEMA}.users CASCADE`);
    await seed(db, config);
    answer = async () => { throw new AiUnavailable('off'); };
    watching = 1;
    bus = new Bus();
    matches = new MatchService(db, bus, 3);
    await matches.load(ID);
    commentary = new CommentaryService(db, matches, bus, llm, () => watching, 10);
    const summaries = new SummaryService(db, matches, bus, llm, () => watching > 0);
    app = createApp({
      config, db, matches, simulators: new Map(), push: new PushService(db, bus, matches, async () => {}),
      predictions: new PredictionService(db, matches, bus),
      chat: new ChatService(db, bus, aiModerator(llm)),
      ai: { ask: new AskService(llm), commentary, summaries },
    });
  });
  afterAll(() => db?.end());

  it('sends balls without waiting for the AI, then gives every ball one stored line', async () => {
    let reply!: () => void;
    const slow = new Promise<void>((r) => { reply = r; });
    answer = async (r) => {
      await slow;
      return { lines: seqsIn(r.prompt).map((seq) => ({ seq, text: 'Arjun Rao is off the mark.' })) };
    };
    const lines = heard('commentary');
    const first = await matches.recordDelivery(ID, runs(1));
    await new Promise((r) => setTimeout(r, 100)); // the AI is now busy with ball 1
    await matches.recordDelivery(ID, dot);
    await matches.recordDelivery(ID, dot);
    expect(first.commentary).toBeNull();
    expect(lines).toHaveLength(0);
    reply();
    await expect.poll(() => lines.flatMap((l) => l.lines.map((x) => x.seq)), { timeout: 5000 }).toEqual([1, 2, 3]);

    const { balls } = (await request(app).get(`/api/matches/${ID}/balls?since=0`)).body;
    expect(balls[0].commentary).toEqual({ text: 'Arjun Rao is off the mark.', source: 'ai' });
    expect(balls[2].commentary.text).toBeTruthy();
    const after = (await request(app).get(`/api/matches/${ID}/commentary?since=1`)).body.commentary;
    expect(after.map((c: { seq: number }) => c.seq)).toEqual([2, 3]);
    // And after a restart it comes back from the database.
    const again = new MatchService(db, new Bus(), 3);
    await again.load(ID);
    expect((await again.ballsSince(ID, 0)).map((b) => b.commentary)).toEqual(balls.map((b: { commentary: unknown }) => b.commentary));
  });

  it('replaces an invented line, and leaves the AI alone when nobody is watching', async () => {
    let calls = 0;
    answer = async (r) => { calls++; return { lines: seqsIn(r.prompt).map((seq) => ({ seq, text: 'Rao races to 99!' })) }; };
    const lines = heard('commentary');
    await matches.recordDelivery(ID, runs(4));
    await expect.poll(() => lines.length, { timeout: 5000 }).toBe(1);
    expect(lines[0].lines[0]).toMatchObject({ source: 'template' });
    expect(lines[0].lines[0].text).not.toContain('99');
    watching = 0;
    await matches.recordDelivery(ID, dot);
    await expect.poll(() => lines.length, { timeout: 5000 }).toBe(2);
    expect(calls).toBe(1);
  });

  it('writes a summary with 3 highlights when each innings ends, with or without the AI', async () => {
    const got = heard('summary');
    answer = async (r) => {
      if (r.lane !== 'summary') throw new AiUnavailable('off');
      const n = (re: RegExp) => Number(r.prompt.split('\n').find((l) => re.test(l))!.split('.')[0]);
      return {
        summary: 'Bengaluru Blasters made 12/0.',
        highlights: [{ fact: n(/top scorer/), text: 'Arjun Rao led the way with 12.' }, { fact: n(/partnership/), text: 'A stand of 12.' }, { fact: n(/sixes hit/), text: 'Rao hit 2 sixes.' }],
      };
    };
    for (const d of [runs(6), runs(6), dot, dot, dot, dot]) await matches.recordDelivery(ID, d);
    await expect.poll(() => got.length, { timeout: 5000 }).toBe(1);
    expect(got[0]).toMatchObject({ innings: 1, source: 'ai', highlights: { length: 3 } });

    answer = async () => { throw new AiUnavailable('off'); };
    for (const d of [runs(6), dot, dot, dot, dot, dot]) await matches.recordDelivery(ID, d);
    await matches.startNextCycle(ID); // the next match starting must not spoil the report
    await expect.poll(() => got.length, { timeout: 5000 }).toBe(2);
    expect(got[1]).toMatchObject({ innings: 2, source: 'template', highlights: { length: 3 } });
    expect(got[1].summary).toContain('Bengaluru Blasters won by 6 runs');
    const { summaries } = (await request(app).get(`/api/matches/${ID}/summaries`)).body;
    expect(summaries.map((s: { innings: number }) => s.innings)).toEqual([2, 1]);
  });

  it('answers over HTTP, checks the question and limits how often', async () => {
    await matches.recordDelivery(ID, runs(4));
    const ask = (question: unknown) => request(app).post(`/api/matches/${ID}/ask`).send({ question });
    const res = await ask('who is the top scorer?');
    expect([res.status, res.body.answer]).toEqual([200, 'Top scorer of the match: Arjun Rao with 4 runs off 1 ball.']);
    expect((await ask('  ')).status).toBe(400);
    expect((await request(app).post('/api/matches/nope/ask').send({ question: 'hi' })).status).toBe(404);
    for (let i = 0; i < 9; i++) expect((await ask('score')).status).toBe(200);
    expect((await ask('score')).status).toBe(429);
  });

  it('blocks what only the AI can recognise with 422', async () => {
    answer = async (r) => ({ category: r.prompt.includes('nobody likes you') ? 'insult' : 'ok' });
    const { token } = (await request(app).post('/api/auth/signup').send({ email: 'a@example.com', password: 'password-1', name: 'ann' })).body;
    const say = (text: string) => request(app).post(`/api/matches/${ID}/chat`).set('Authorization', `Bearer ${token}`).send({ text });
    expect((await say('nobody likes you')).status).toBe(422);
    expect((await say('what an over')).status).toBe(201);
  });
});
