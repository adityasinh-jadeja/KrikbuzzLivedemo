import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig, type Config } from '../src/config.js';
import { createPool, type Db } from '../src/db/pool.js';

// Two real servers on one database and the real Redis. They reach Redis through a small
// proxy, so the test can cut the connection in the middle of a match.
const SCHEMA = 'test_cluster';
const PORTS = [18_481, 18_482];
const ADMIN = { email: 'cluster-admin@krikbuzz.test', password: 'cluster-test-only' };

let config: Config | null = null;
try { config = loadConfig({ APP_ENV: 'test' }); } catch { /* no database */ }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = (fn: () => unknown, timeout = 15_000) => expect.poll(async () => !!(await fn()), { timeout, interval: 50 }).toBe(true);
type Msg = Record<string, any>;

describe.skipIf(!config?.REDIS_URL)('two servers joined by Redis', () => {
  const sockets = new Set<net.Socket>();
  let redisUp = true;
  let proxy: net.Server;
  let servers: ChildProcess[] = [];
  let db: Db;
  let tokens: string[] = [];
  let admin: string;
  const logs = ['', ''];

  const api = async (server: number, method: string, url: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://localhost:${PORTS[server]}/api${url}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return { status: res.status, body: (await res.json()) as Msg };
  };
  const say = (server: number, fan: number, text: string) => api(server, 'POST', '/matches/demo/chat', { text }, tokens[fan]);
  const connect = async (server: number, query = '') => {
    const ws = new WebSocket(`ws://localhost:${PORTS[server]}/ws?matchId=demo${query}`);
    const got: Msg[] = [];
    ws.on('message', (d) => got.push({ ...JSON.parse(String(d)), at: performance.now() }));
    await until(() => got.length);
    return {
      ws, got,
      seqs: () => got.filter((m) => m.type === 'ball').map((m) => m.seq as number),
      chat: () => got.flatMap((m) => (m.type === 'chat' ? [m] : m.type === 'chats' ? m.messages : [])).map((m: Msg) => m.text as string),
    };
  };
  const inOrder = (seqs: number[]) => expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i));

  beforeAll(async () => {
    const real = new URL(config!.REDIS_URL!);
    proxy = net.createServer((c) => {
      if (!redisUp) return void c.destroy();
      const up = net.connect(Number(real.port), real.hostname);
      for (const s of [c, up]) {
        sockets.add(s);
        s.on('error', () => {});
        s.on('close', () => { sockets.delete(s); c.destroy(); up.destroy(); });
      }
      c.pipe(up).pipe(c);
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    const url = new URL(real);
    url.hostname = '127.0.0.1';
    url.port = String((proxy.address() as net.AddressInfo).port);

    db = createPool(config!);
    await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    for (const [i, port] of PORTS.entries()) {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
        cwd: path.resolve(import.meta.dirname, '..'),
        env: {
          ...process.env, PORT: String(port), DB_SCHEMA: SCHEMA, APP_ENV: 'test', SIM_ENABLED: 'true', SIM_INTERVAL_MS: '1000',
          ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, GEMINI_API_KEY: '', REDIS_URL: url.href,
        },
      });
      for (const s of [child.stdout!, child.stderr!]) s.on('data', (d) => { logs[i] += d; });
      servers.push(child);
      const end = Date.now() + 40_000;
      while (!logs[i].includes('[redis] connected')) {
        if (Date.now() > end || child.exitCode !== null) throw new Error(`Server ${i} did not start:\n${logs[i]}`);
        await wait(100);
      }
    }
    admin = (await api(0, 'POST', '/auth/login', ADMIN)).body.token;
    for (const n of [0, 1, 2, 3]) {
      tokens.push((await api(n % 2, 'POST', '/auth/signup', { email: `fan${n}@example.com`, password: 'password-1', name: `Fan ${n}` })).body.token);
    }
  }, 90_000);
  afterAll(async () => {
    servers.forEach((s) => s.kill());
    proxy?.close();
    sockets.forEach((s) => s.destroy());
    await db?.end();
  });

  it('gives fans on both servers the same balls, in order, within 1 second', async () => {
    const fans = await Promise.all([0, 1, 0, 1].map((s) => connect(s)));
    await until(() => fans.every((f) => f.seqs().length >= 6));
    fans.forEach((f) => inOrder(f.seqs()));
    const shared = fans[0].seqs().filter((s) => fans.every((f) => f.seqs().includes(s)));
    expect(shared.length).toBeGreaterThan(4);
    for (const seq of shared) {
      const at = fans.map((f) => f.got.find((m) => m.type === 'ball' && m.seq === seq)!.at);
      expect(Math.max(...at) - Math.min(...at)).toBeLessThan(1000);
    }
    fans.forEach((f) => f.ws.close());
  });

  it('replays missed balls when a fan reconnects to the other server', async () => {
    const a = await connect(0, '&since=0');
    await until(() => a.seqs().length >= 4);
    a.ws.close();
    await wait(2500);
    const b = await connect(1, `&since=${a.seqs().at(-1)}`);
    await until(() => b.seqs().length >= 4);
    b.ws.close();
    inOrder([...a.seqs(), ...b.seqs()]);
    expect(a.seqs()[0]).toBe(1);
  });

  it('carries chat and one shared commentary line per ball to both servers', async () => {
    const fans = await Promise.all([connect(0), connect(1)]);
    expect((await say(0, 0, 'hello from server one')).status).toBe(201);
    expect((await say(1, 1, 'hello from server two')).status).toBe(201);
    await until(() => fans.every((f) => f.chat().length === 2));
    fans.forEach((f) => expect(f.chat().sort()).toEqual(['hello from server one', 'hello from server two']));
    const lines = (f: { got: Msg[] }) => f.got.filter((m) => m.type === 'commentary').flatMap((m) => m.lines as Msg[]);
    await until(() => fans.every((f) => lines(f).length), 25_000);
    const theirs = new Map(lines(fans[1]).map((l) => [l.seq, l.text]));
    const both = lines(fans[0]).filter((l) => theirs.has(l.seq));
    expect(both.length).toBeGreaterThan(0);
    both.forEach((l) => expect(theirs.get(l.seq)).toBe(l.text));
    fans.forEach((f) => f.ws.close());
  }, 40_000);

  it('removes a hidden message and a banned fan on both servers', async () => {
    const fans = await Promise.all([connect(0), connect(1)]);
    const removed = (f: { got: Msg[] }) => f.got.filter((m) => m.type === 'chat_removed');
    const { message } = (await say(0, 0, 'please hide this')).body;
    expect((await api(1, 'POST', `/matches/demo/chat/${message.id}/hide`, {}, admin)).status).toBe(200);
    await until(() => fans.every((f) => removed(f).some((m) => m.id === message.id)), 3000);
    const ban = (banned: boolean) => api(1, 'POST', '/matches/demo/bans', { userId: message.user.id, banned }, admin);
    expect((await ban(true)).status).toBe(200);
    await until(() => fans.every((f) => removed(f).some((m) => m.userId === message.user.id)), 3000);
    expect((await say(0, 0, 'still here?')).status).toBe(403);
    await ban(false);
    fans.forEach((f) => f.ws.close());
  });

  it('counts the chat limit across both servers', async () => {
    const sent: number[] = [];
    for (let i = 0; i < 6; i++) sent.push((await say(i % 2, 2, `message ${i}`)).status);
    expect(sent).toEqual([201, 201, 201, 201, 201, 429]);
  });

  it('applies an admin pause and speed change made on either server', async () => {
    const fans = await Promise.all([connect(0), connect(1)]);
    const sim = (server: number, body: object) => api(server, 'POST', '/matches/demo/simulate', body, admin);
    await sim(1, { action: 'stop' });
    await until(() => fans.every((f) => f.got.some((m) => m.type === 'status' && m.paused)), 3000);
    await sim(0, { action: 'start' });
    await until(() => fans.every((f) => f.got.some((m) => m.type === 'status' && !m.paused)), 3000);
    // Only one server bowls. Whichever takes the request, the other must follow.
    expect((await sim(1, { action: 'speed', intervalMs: 700 })).status).toBe(200);
    await until(async () => (await sim(0, { action: 'start' })).body.simulator.intervalMs === 700, 3000);
    fans.forEach((f) => f.ws.close());
  });

  it('loses no ball or chat message while Redis is down, and recovers', async () => {
    const fans = await Promise.all([connect(0), connect(1)]);
    redisUp = false;
    sockets.forEach((s) => s.destroy());
    await wait(500);
    expect((await say(0, 3, 'sent while Redis is down')).status).toBe(201);
    await until(() => fans.every((f) => f.chat().includes('sent while Redis is down')), 6000);
    const during = fans.map((f) => f.seqs().length);
    await until(() => fans.every((f, i) => f.seqs().length >= during[i] + 3));
    redisUp = true;
    await until(() => sockets.size === 8); // 2 servers, 2 connections each, both ends
    await wait(1500);
    const t = performance.now();
    await say(1, 1, 'Redis is back');
    await until(() => fans.every((f) => f.chat().includes('Redis is back')));
    expect(performance.now() - t).toBeLessThan(2000);
    fans.forEach((f) => {
      inOrder(f.seqs());
      expect(new Set(f.chat()).size).toBe(f.chat().length); // nothing shown twice
      f.ws.close();
    });
  }, 45_000);

  it('keeps bowling when the server that was bowling dies', async () => {
    const survivor = await connect(1);
    servers[0].kill('SIGKILL');
    const before = survivor.seqs().length;
    await until(() => survivor.seqs().length >= before + 4);
    inOrder(survivor.seqs());
    survivor.ws.close();
  });
});
