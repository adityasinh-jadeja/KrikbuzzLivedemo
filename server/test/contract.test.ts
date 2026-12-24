import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { DEMO_FAN } from '../src/db/seed.js';

// The assignment's required contract, checked from outside: the real server runs as its own
// process, in its own schema and without an AI key, and is called over HTTP and WebSocket.
const PORT = 18_473;
const API = `http://localhost:${PORT}/api`;
const SCHEMA = 'test_contract';
const ADMIN = { email: 'contract-admin@krikbuzz.test', password: randomUUID() };

let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

type Json = Record<string, any>;
interface Msg extends Json { type: string; at: number }

async function call(method: string, url: string, body?: unknown, token?: string): Promise<{ status: number; body: Json }> {
  const res = await fetch(API + url, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Json };
}
const get = (url: string, token?: string) => call('GET', url, undefined, token);
const post = (url: string, body: unknown, token?: string) => call('POST', url, body, token);

/** A fan on the WebSocket who keeps everything received. */
function connect(since?: number) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const got: Msg[] = [];
  ws.on('message', (d) => got.push({ ...JSON.parse(String(d)), at: performance.now() }));
  const balls = () => got.filter((m) => m.type === 'ball');
  return { ws, got, balls, seqs: () => balls().map((b) => b.seq as number) };
}
const until = (fn: () => boolean, timeout = 15_000) => expect.poll(fn, { timeout, interval: 50 }).toBe(true);
const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

describe.skipIf(!hasDb)('required contract', () => {
  let server: ChildProcess;
  let log = '';
  let fan: string;

  beforeAll(async () => {
    const db = createPool(loadConfig({ APP_ENV: 'test' }));
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`); // so it also proves a first start on an empty database
    await db.end();
    server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: {
        ...process.env, PORT: String(PORT), DB_SCHEMA: SCHEMA, APP_ENV: 'test', SIM_ENABLED: 'true', SIM_INTERVAL_MS: '400',
        ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, GEMINI_API_KEY: '', REDIS_URL: '',
      },
    });
    server.stdout!.on('data', (d) => { log += d; });
    server.stderr!.on('data', (d) => { log += d; });
    const deadline = Date.now() + 50_000;
    while ((await get('/health').catch(() => null))?.status !== 200) {
      if (Date.now() > deadline || server.exitCode !== null) throw new Error(`The server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  });
  afterAll(() => {
    server?.kill();
    const errors = log.split('\n').filter((l) => /error|failed/i.test(l));
    if (errors.length) console.log(errors.join('\n'));
  });

  it('GET /api/health', async () => {
    expect(await get('/health')).toEqual({ status: 200, body: { status: 'ok' } });
  });

  it('signup and login return a token and the user, never the password', async () => {
    const who = { email: 'Fan.One@example.com', password: 'a-good-password', name: 'Fan One' };
    const up = await post('/auth/signup', { ...who, role: 'admin' });
    expect([up.status, up.body.user]).toEqual([201, { id: expect.any(String), email: 'fan.one@example.com', name: 'Fan One', role: 'fan' }]);
    const back = await post('/auth/login', { email: who.email, password: who.password });
    expect([back.status, typeof back.body.token, back.body.user]).toEqual([200, 'string', up.body.user]);
    fan = back.body.token;
    expect((await post('/auth/signup', who)).status).toBe(409);
    expect((await post('/auth/login', { ...who, password: 'wrong' })).status).toBe(401);
    expect((await post('/auth/signup', { email: 'nope', password: 'x', name: '' })).status).toBe(400);
  });

  it('the demo fan in the README can log in', async () => {
    const { status, body } = await post('/auth/login', { email: DEMO_FAN.email, password: DEMO_FAN.password });
    expect([status, body.user.role]).toEqual([200, 'fan']);
  });

  it('GET /api/matches lists the live demo match', async () => {
    const { body } = await get('/matches');
    expect(body.matches[0]).toMatchObject({ id: 'demo', status: 'live', score: { runs: expect.any(Number), wickets: expect.any(Number), overs: expect.any(String), runRate: expect.any(Number) } });
  });

  it('GET balls returns every ball after since, in order', async () => {
    await expect.poll(async () => (await get('/matches/demo')).body.lastSeq, { timeout: 15_000 }).toBeGreaterThan(6);
    const { balls } = (await get('/matches/demo/balls?since=0')).body;
    expect(balls.map((b: Msg) => b.seq)).toEqual(run(1, balls.length));
    expect(balls[0].type).toBe('ball');
    expect((await get('/matches/demo/balls?since=3')).body.balls[0].seq).toBe(4);
    expect((await get('/matches/demo/balls?since=abc')).status).toBe(400);
    expect((await get('/matches/nope/balls?since=0')).status).toBe(404);
  });

  it('WS sends every ball to every fan within 1 second', async () => {
    const fans = Array.from({ length: 40 }, () => connect());
    await until(() => fans.every((f) => f.balls().length >= 4));
    const shared = fans[0].seqs().filter((s) => fans.every((f) => f.seqs().includes(s)));
    expect(shared.length).toBeGreaterThan(1);
    for (const seq of shared) {
      const times = fans.map((f) => f.balls().find((b) => b.seq === seq)!.at);
      expect(Math.max(...times) - Math.min(...times)).toBeLessThan(1000);
    }
    fans.forEach((f) => f.ws.close());
  });

  it('WS replays what a reconnecting fan missed, in order, before live balls', async () => {
    const first = connect(0);
    await until(() => first.balls().length >= 5);
    first.ws.close();
    const last = first.seqs().at(-1)!;
    await new Promise((r) => setTimeout(r, 1500));
    const again = connect(last);
    await until(() => again.balls().length >= 7);
    again.ws.close();
    expect([...first.seqs(), ...again.seqs()]).toEqual(run(1, first.balls().length + again.balls().length));
  });

  it('predictions, leaderboard and chat', async () => {
    const guess = { innings: 2, over: 20, bucket: '6-10' };
    expect((await post('/matches/demo/predictions', guess)).status).toBe(401);
    expect((await post('/matches/demo/predictions', guess, fan)).status).toBe(201);
    expect((await post('/matches/demo/predictions', guess, fan)).status).toBe(409);
    expect((await post('/matches/demo/predictions', { ...guess, bucket: '7' }, fan)).status).toBe(400);
    expect(await get('/matches/demo/leaderboard')).toMatchObject({ status: 200, body: { leaderboard: [] } });
    expect((await post('/matches/demo/chat', { text: 'hi' })).status).toBe(401);
    expect((await post('/matches/demo/chat', { text: 'What a match' }, fan)).status).toBe(201);
    expect((await post('/matches/demo/chat', { text: 'you bastard' }, fan)).status).toBe(422);
    for (let i = 0; i < 3; i++) await post('/matches/demo/chat', { text: `over ${i}` }, fan);
    expect((await post('/matches/demo/chat', { text: 'sixth' }, fan)).status).toBe(429);
  });

  it('ask returns an answer', async () => {
    const { status, body } = await post('/matches/demo/ask', { question: 'who is the top scorer?' });
    expect([status, body.answer]).toEqual([200, expect.stringMatching(/\w/)]);
  });

  it('simulate is for admins only, and a pause reaches fans', async () => {
    expect((await post('/matches/demo/simulate', { action: 'stop' })).status).toBe(401);
    expect((await post('/matches/demo/simulate', { action: 'stop' }, fan)).status).toBe(403);
    expect((await post('/matches/demo/simulate', { action: 'stop' }, `${fan}x`)).status).toBe(401);
    const admin = (await post('/auth/login', ADMIN)).body.token;
    const watcher = connect();
    await until(() => watcher.got.some((m) => m.type === 'welcome'));
    expect((await post('/matches/demo/simulate', { action: 'stop' }, admin)).status).toBe(200);
    await until(() => watcher.got.some((m) => m.type === 'status' && m.paused));
    expect((await post('/matches/demo/simulate', { action: 'start' }, admin)).status).toBe(200);
    const before = watcher.balls().length;
    await until(() => watcher.balls().length > before);
    watcher.ws.close();
  });
});
