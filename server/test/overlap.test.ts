import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { seededRng } from '../src/cricket/outcomes.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool, type Db } from '../src/db/pool.js';
import { DEMO_MATCH, seed } from '../src/db/seed.js';
import { Bus } from '../src/lib/bus.js';
import { MatchService, StaleStateError } from '../src/match/service.js';
import { Simulator } from '../src/match/simulator.js';

// Needs a database. Runs in its own schema, so it never touches the live match.
const SCHEMA = 'test_overlap';
const ID = DEMO_MATCH.id;
const dot = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null } as const;
const four = { ...dot, runsBat: 4 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let hasDb = true;
try { loadConfig(); } catch { hasDb = false; }

describe.skipIf(!hasDb)('two instances on one database', () => {
  const config = hasDb
    ? loadConfig({ APP_ENV: 'test', DB_SCHEMA: SCHEMA, ADMIN_EMAIL: '', ADMIN_PASSWORD: '', SIM_OVERS: '1' })
    : (undefined as never);
  let db: Db;

  const instance = async () => {
    const bus = new Bus();
    const seen: number[] = [];
    bus.on('ball', (b) => seen.push(b.seq));
    const matches = new MatchService(db, bus, 3);
    await matches.load(ID);
    return { matches, seen };
  };
  const from1 = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  beforeAll(async () => {
    db = createPool(config);
    await runMigrations(db, SCHEMA);
  });
  beforeEach(async () => {
    await db.query(`TRUNCATE ${SCHEMA}.matches CASCADE`);
    await seed(db, config);
  });
  afterAll(() => db?.end());

  it('refuses a ball from an out-of-date instance, then catches it up', async () => {
    const [a, b] = await Promise.all([instance(), instance()]);
    await a.matches.recordDelivery(ID, four);
    await expect(b.matches.recordDelivery(ID, dot)).rejects.toThrow(StaleStateError);
    expect(await b.matches.sync(ID)).toBe(1);
    expect(b.matches.summary(ID)).toEqual(a.matches.summary(ID));
    await b.matches.recordDelivery(ID, dot);
    expect(b.seen).toEqual([1, 2]); // both balls reached this instance's fans
    expect((await b.matches.ballsSince(ID, 0)).map((x) => x.seq)).toEqual([1, 2]);
  });

  it('follows the other instance into a new match', async () => {
    const [a, b] = await Promise.all([instance(), instance()]);
    await a.matches.recordDelivery(ID, four);
    await a.matches.startNextCycle(ID);
    await a.matches.recordDelivery(ID, dot);
    await b.matches.sync(ID);
    expect(b.seen).toEqual([1, 2]);
    expect(b.matches.detail(ID)).toEqual(a.matches.detail(ID));
  });

  it('hands over between simulators with no gap, repeat or double bowling', async () => {
    const [a, b] = await Promise.all([instance(), instance()]);
    const simA = new Simulator(a.matches, ID, 400, seededRng(1));
    const simB = new Simulator(b.matches, ID, 400, seededRng(2));
    await simA.start();
    await expect.poll(() => a.seen.length, { timeout: 10_000 }).toBeGreaterThan(1);
    await simB.start(); // the new deploy comes up while the old one is bowling
    const before = a.seen.length;
    await wait(3000);
    const bowled = a.seen.length - before;
    expect(bowled).toBeLessThanOrEqual(9); // one bowler's pace, not two
    await simA.halt();
    const atHandover = a.seen.length;
    await expect.poll(() => b.seen.length, { timeout: 10_000 }).toBeGreaterThan(atHandover + 2);
    await simB.halt();
    expect(b.seen).toEqual(from1(b.seen.length));
    const stored = await db.query<{ seq: string }>('SELECT seq FROM balls ORDER BY seq');
    expect(stored.rows.map((r) => Number(r.seq))).toEqual(from1(b.seen.length));
  });

  it('obeys an admin pause made on another instance', async () => {
    const [a, b] = await Promise.all([instance(), instance()]);
    const simA = new Simulator(a.matches, ID, 300, seededRng(3));
    const simB = new Simulator(b.matches, ID, 300, seededRng(4));
    await simA.start();
    await simB.start();
    await expect.poll(() => a.seen.length, { timeout: 10_000 }).toBeGreaterThan(1);
    await simB.stop();
    await wait(800);
    const paused = a.matches.lastSeq(ID);
    await wait(2000);
    expect(a.matches.lastSeq(ID)).toBe(paused);
    expect(simA.status().running).toBe(false);
    await simB.start();
    await expect.poll(() => Math.max(a.matches.lastSeq(ID), b.matches.lastSeq(ID)), { timeout: 10_000 }).toBeGreaterThan(paused);
    await Promise.all([simA.halt(), simB.halt()]);
  });
});
