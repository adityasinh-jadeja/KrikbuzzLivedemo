import { describe, expect, it } from 'vitest';
import { applyDelivery, newMatch, type Delivery, type Player, type Squads } from '../src/cricket/engine.js';
import { randomDelivery, seededRng } from '../src/cricket/outcomes.js';
import { endsOver, firstOpenOver, isOpen, pointsFor } from '../src/cricket/predictions.js';
import { localModerator } from '../src/fans/moderation.js';
import { SlidingWindow } from '../src/lib/rate-limit.js';

const side = (team: 'A' | 'B', from: number): Player[] =>
  Array.from({ length: 11 }, (_, i) => ({ id: from + i, team, name: `${team}${i}`, battingOrder: i + 1 }));
const squads: Squads = { A: side('A', 1), B: side('B', 12) };
const dot: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null };
const wide: Delivery = { ...dot, extrasType: 'wide', extrasRuns: 1 };

function bowl(deliveries: Delivery[], overs = 2) {
  let state = newMatch(1, overs, squads);
  let last;
  for (const d of deliveries) ({ state, record: last } = applyDelivery(state, d));
  return { state, last };
}

describe('prediction rules', () => {
  it.each([
    ['0-5', 0, 10], ['0-5', 5, 10], ['0-5', 6, 3], ['0-5', 10, 3], ['0-5', 11, 0],
    ['6-10', 5, 3], ['6-10', 6, 10], ['6-10', 10, 10], ['6-10', 11, 3],
    ['11+', 5, 0], ['11+', 10, 3], ['11+', 11, 10], ['11+', 36, 10],
  ] as const)('%s with %i runs scores %i', (bucket, runs, points) => {
    expect(pointsFor(bucket, runs)).toBe(points);
  });

  it('locks an over on its first ball, even a wide', () => {
    const before = bowl([]);
    expect(firstOpenOver(before.state, before.last)).toEqual({ innings: 1, over: 1 });
    const after = bowl([wide]);
    expect(firstOpenOver(after.state, after.last)).toEqual({ innings: 1, over: 2 });
    expect(isOpen(after.state, after.last, { innings: 1, over: 1 })).toBe(false);
    expect(isOpen(after.state, after.last, { innings: 1, over: 2 })).toBe(true);
    expect(isOpen(after.state, after.last, { innings: 2, over: 1 })).toBe(true);
    expect(isOpen(after.state, after.last, { innings: 1, over: 3 })).toBe(false); // only 2 overs in this match
  });

  it('keeps the next over open between overs', () => {
    const { state, last } = bowl(Array(6).fill(dot));
    expect(firstOpenOver(state, last)).toEqual({ innings: 1, over: 2 });
  });

  it('moves to the second innings during the last over, then closes for the match', () => {
    const lastOver = bowl(Array(7).fill(dot));
    expect(firstOpenOver(lastOver.state, lastOver.last)).toEqual({ innings: 2, over: 1 });
    const done = bowl([...Array(12).fill(dot), { ...dot, runsBat: 4 }]);
    expect(done.state.done).toBe(true);
    expect(firstOpenOver(done.state, done.last)).toBeNull();
  });

  it('closes unbowled overs when a side is all out', () => {
    const { state, last } = bowl(Array(10).fill({ ...dot, wicketType: 'bowled' }));
    expect(state.current.innings).toBe(2);
    expect(isOpen(state, last, { innings: 1, over: 2 })).toBe(false);
  });

  it('spots the end of every over, including innings that stop part-way', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rng = seededRng(seed);
      let state = newMatch(seed, 5, squads);
      while (!state.done) {
        const r = applyDelivery(state, randomDelivery(rng));
        const moved = r.state.done || r.state.current.innings !== r.record.innings || (r.record.isLegal && r.state.current.legalBalls % 6 === 0);
        expect(endsOver(r.record)).toBe(moved);
        state = r.state;
      }
    }
  });
});

describe('chat filter', () => {
  const blocked = async (text: string) => !(await localModerator(text)).ok;

  it.each([
    'fuck this', 'F.U.C.K off', 'f u c k', 'fuuuuck', 'sh1t umpire', 'you b!tch', 'what an a$$hole', 'madarchod', 'chutiya ump',
    'kill yourself', 'kys', 'buy now at www.scam.example', 'win cash cricbet.com', 'https://x.y/z', 'fück off',
    // buried inside a longer word
    'hahahhahhaaaaaaaFUCKaaaaaaaaaaahahhahhaaaaaaaa', 'hahafuckhaha', 'lolfuuuuckkklol', 'xxf4ckxx fuck', 'hahaSHIThaha', 'yaarmadarchodhai',
    'abchutiyaxyz', 'hahab1tchhaha', 'lolRANDIlol',
  ])('blocks %s', async (t) => expect(await blocked(t)).toBe(true));

  it.each([
    'What a six!!', 'Wankhede crowd is loud', 'classic cover drive, massive hit', 'need 11 runs from 4 balls', 'killer yorker!',
    'Pakistan or India?', 'shot of the day 100%', 'he hit it for 4!', 'Scunthorpe fans here', 'out for a duck lol', 'gg well played',
    'great over.what a finish', 'क्या शॉट है', '🔥🔥🔥', 'assassin with the ball', 'He got 50* off 23', 'cocky shot',
    // ordinary words and names that contain a rude one
    'what a mishit', 'Akshit and Harshit are opening', 'SCUNTHORPE', 'he sniggered', 'Randive to bowl', 'Swank hotel', 'pass.hole in the field',
    'IPL and BCCI', 'McCullum', 'hahahahaha', 'WHAT A SHOTttttt', 'wait a bit.chase is on',
  ])('allows %s', async (t) => expect(await blocked(t)).toBe(false));
});

describe('rate limit', () => {
  it('allows 5 in any 10 seconds, per person', () => {
    let now = 0;
    const limit = new SlidingWindow(5, 10_000, () => now);
    for (let i = 0; i < 5; i++) { now = i * 1000; expect(limit.hit('a')).toBe(0); }
    now = 5000;
    expect(limit.hit('a')).toBe(5000);
    expect(limit.hit('b')).toBe(0);
    now = 10_001;
    expect(limit.hit('a')).toBe(0); // the first one has aged out
    expect(limit.hit('a')).toBeGreaterThan(0);
  });
});
