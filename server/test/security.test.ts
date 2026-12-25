import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AskService } from '../src/ai/ask.js';
import { CommentaryService } from '../src/ai/commentary.js';
import { SummaryService } from '../src/ai/summary.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { DEMO_FAN, DEMO_MATCH, seed } from '../src/db/seed.js';
import { ChatService } from '../src/fans/chat.js';
import { localModerator } from '../src/fans/moderation.js';
import { nameProblem } from '../src/fans/names.js';
import { PushService } from '../src/fans/push.js';
import { PredictionService } from '../src/fans/predictions.js';
import { Bus } from '../src/lib/bus.js';
import { visitorKey } from '../src/lib/visitor.js';
import { MatchService } from '../src/match/service.js';

const SCHEMA = 'test_security';
const ADMIN = { email: 'boss@example.com', password: 'first-test-password' };
let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

describe('names', () => {
  it.each(['Admin', 'ADMIN', ' a d m i n ', 'Adm1n', 'Admin!', 'The Admin', 'Àdmin', 'Ad\u200bmin', 'Administrator', 'moderator', 'Krikbuzz Live', 'fuck you', 'hahaFUCKhaha'])(
    'refuses %j', async (n) => expect(await nameProblem(n)).toBeTruthy());
  it.each(['Kash', 'aditya', 'Test Admin 7', 'Admire', 'Fan One', 'Akshit', 'विराट', 'Demo Fan', 'Badminton Bob'])(
    'accepts %j', async (n) => expect(await nameProblem(n)).toBeNull());
});

describe('visitor address', () => {
  const key = (headers: Record<string, string>, ip = '10.0.0.1') => visitorKey({ ip, header: (n: string) => headers[n] } as never);
  it('uses the address Cloudflare saw, not one the visitor can write', () => {
    expect(key({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' })).toBe('203.0.113.9');
    expect(key({})).toBe('10.0.0.1');
    expect(key({ 'cf-connecting-ip': 'nonsense' })).toBe('10.0.0.1');
  });
  it('counts one IPv6 network as one visitor', () => {
    expect(key({ 'cf-connecting-ip': '2001:db8:1:2:aaaa::1' })).toBe(key({ 'cf-connecting-ip': '2001:db8:1:2:bbbb::9' }));
    expect(key({ 'cf-connecting-ip': '2001:db8:1:3::1' })).not.toBe(key({ 'cf-connecting-ip': '2001:db8:1:2::1' }));
    expect(key({}, '::ffff:10.1.2.3')).toBe('10.1.2.3');
  });
});

describe.skipIf(!hasDb)('account security', () => {
  const load = (password: string) => loadConfig({ APP_ENV: 'test', DB_SCHEMA: SCHEMA, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: password });
  const config = hasDb ? load(ADMIN.password) : (undefined as never);
  let db: Db;
  let app: ReturnType<typeof createApp>;
  const from = (ip: string) => ({ 'cf-connecting-ip': ip });
  const login = (email: string, password: string, ip = '203.0.113.1') => request(app).post('/api/auth/login').set(from(ip)).send({ email, password });
  const signup = (n: number, ip: string, name = 'Fan') => request(app).post('/api/auth/signup').set(from(ip)).send({ email: `f${ip}-${n}@example.com`, password: 'password-1', name });
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = createPool(config);
    await runMigrations(db, SCHEMA);
  });
  beforeEach(async () => {
    await db.query(`TRUNCATE ${SCHEMA}.matches, ${SCHEMA}.users CASCADE`);
    await seed(db, config);
    const bus = new Bus();
    const matches = new MatchService(db, bus, 3);
    await matches.load(DEMO_MATCH.id);
    app = createApp({
      config, db, matches, simulators: new Map(), push: new PushService(db, bus, matches, async () => {}), predictions: new PredictionService(db, matches, bus), chat: new ChatService(db, bus, localModerator),
      ai: { ask: new AskService(null), commentary: new CommentaryService(db, matches, bus, null, () => 0), summaries: new SummaryService(db, matches, bus, null, () => false) },
    });
  });
  afterAll(() => db?.end());

  it('stops password guessing, for that visitor and account only', async () => {
    const tries = await Promise.all(Array.from({ length: 12 }, () => login(ADMIN.email, 'a wrong guess')));
    expect(tries.map((r) => r.status).sort()).toEqual([...Array(10).fill(401), 429, 429]);
    const right = await login(ADMIN.email, ADMIN.password);
    expect([right.status, right.body.error]).toEqual([429, 'rate_limited']); // even the right password has to wait
    expect(Number(right.headers['retry-after'])).toBeGreaterThan(0);
    expect((await login(DEMO_FAN.email, DEMO_FAN.password)).status).toBe(200);
    expect((await login(ADMIN.email, ADMIN.password, '203.0.113.2')).status).toBe(200); // the real admin, elsewhere
  }, 30_000);

  it('lets many judges on one network use the demo login', async () => {
    for (let i = 0; i < 15; i++) expect((await login(DEMO_FAN.email, DEMO_FAN.password)).status).toBe(200);
  }, 30_000);

  it('limits sign-ups from one address', async () => {
    const first = await Promise.all(Array.from({ length: 41 }, (_, n) => signup(n, '203.0.113.5')));
    expect(first.filter((r) => r.status === 201)).toHaveLength(40);
    expect(first.filter((r) => r.status === 429)).toHaveLength(1);
    expect((await signup(1, '203.0.113.6')).status).toBe(201);
  }, 40_000);

  it('refuses a reserved name with a clear message', async () => {
    const res = await signup(1, '203.0.113.7', 'Admin');
    expect([res.status, res.body.details[0].field]).toEqual([400, 'name']);
  });

  it('ends admin logins when the password changes, but not on a restart', async () => {
    const { token } = (await login(ADMIN.email, ADMIN.password)).body;
    const bans = () => request(app).get('/api/matches/demo/bans').set(as(token));
    expect((await bans()).status).toBe(200);
    await seed(db, config);
    expect((await bans()).status).toBe(200);
    await seed(db, load('second-test-password'));
    expect((await bans()).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set(as(token))).status).toBe(401);
  });

  it('gives admins 12 hours and fans 7 days', async () => {
    const hours = async (email: string, password: string) => {
      const { token, user } = (await login(email, password)).body;
      const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      expect((await request(app).get('/api/auth/me').set(as(token))).body).toEqual({ user });
      return (p.exp - p.iat) / 3600;
    };
    expect(await hours(ADMIN.email, ADMIN.password)).toBe(12);
    expect(await hours(DEMO_FAN.email, DEMO_FAN.password)).toBe(168);
  });

  it('marks real admins in chat', async () => {
    for (const who of [ADMIN, DEMO_FAN]) {
      const { token } = (await login(who.email, who.password)).body;
      await request(app).post('/api/matches/demo/chat').set(as(token)).send({ text: 'hello' });
    }
    const { messages } = (await request(app).get('/api/matches/demo/chat')).body;
    expect(messages.map((m: { user: { name: string; admin?: boolean } }) => [m.user.name, m.user.admin])).toEqual([['Admin', true], ['Demo Fan', undefined]]);
  });

  it('sends the browser protections on every answer', async () => {
    for (const url of ['/api/health', '/api/nope', '/']) {
      const { headers } = await request(app).get(url).set('X-Forwarded-Proto', 'https');
      expect(headers['content-security-policy']).toMatch(/default-src 'self'.*frame-ancestors 'none'/);
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['strict-transport-security']).toMatch(/max-age=\d{7,}/);
    }
    expect((await request(app).get('/api/health')).headers['strict-transport-security']).toBeUndefined(); // plain http on a developer's computer
  });
});
