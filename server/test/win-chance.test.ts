import { describe, expect, it } from 'vitest';
import { applyDelivery, newMatch, type MatchState, type Player, type Squads } from '../src/cricket/engine.js';
import { BALL_ODDS, randomDelivery, seededRng } from '../src/cricket/outcomes.js';
import { winChance } from '../src/cricket/winChance.js';

const side = (team: 'A' | 'B', from: number): Player[] =>
  Array.from({ length: 11 }, (_, i) => ({ id: from + i, team, name: `${team}${i}`, battingOrder: i + 1 }));
const squads: Squads = { A: side('A', 1), B: side('B', 12) };

/** Plays the rest of a match many times on the real engine and counts who wins. */
function played(from: MatchState, times: number): number {
  const rng = seededRng(99);
  const team = from.current.battingTeam;
  let won = 0;
  for (let i = 0; i < times; i++) {
    let s = from;
    while (!s.done) s = applyDelivery(s, randomDelivery(rng)).state;
    won += s.result!.winner === team ? 1 : s.result!.winner === null ? 0.5 : 0;
  }
  return won / times;
}
const at = (overs: number, current: Partial<MatchState['current']>): MatchState => {
  const m = newMatch(1, overs, squads);
  return { ...m, current: { ...m.current, nextBatterIndex: 2 + (current.wickets ?? 0), ...current } };
};

describe('win chance', () => {
  it('uses chances that add up to 1', () => {
    expect(BALL_ODDS.reduce((n, o) => n + o.chance, 0)).toBeCloseTo(1, 10);
  });

  it.each([
    ['the start of a match', at(5, {})],
    ['a good first innings', at(5, { runs: 40, wickets: 1, legalBalls: 18 })],
    ['a first innings falling apart', at(5, { runs: 12, wickets: 7, legalBalls: 15 })],
    ['a close chase', at(5, { innings: 2, target: 45, runs: 20, wickets: 3, legalBalls: 14 })],
    ['the last pair', at(5, { innings: 2, target: 30, runs: 20, wickets: 9, legalBalls: 20 })],
    ['a 20-over chase', at(20, { innings: 2, target: 164, runs: 98, wickets: 2, legalBalls: 70 })],
  ])('agrees with playing the match out from %s', (_, state) => {
    expect(Math.abs(winChance(state.current, state.oversPerInnings) - played(state, 8000))).toBeLessThan(0.02);
  });

  it('knows a finished match', () => {
    const end = { innings: 2 as const, wickets: 4, legalBalls: 120, target: 150 };
    expect(winChance({ ...end, runs: 150 }, 20)).toBe(1);
    expect(winChance({ ...end, runs: 149 }, 20)).toBe(0.5); // tied
    expect(winChance({ ...end, runs: 120 }, 20)).toBe(0);
    expect(winChance({ ...end, runs: 120, wickets: 10, legalBalls: 90 }, 20)).toBe(0);
  });

  it('goes up with runs and down with wickets', () => {
    const p = { innings: 2 as const, runs: 80, wickets: 3, legalBalls: 60, target: 160 };
    const now = winChance(p, 20);
    expect(winChance({ ...p, runs: 86, legalBalls: 61 }, 20)).toBeGreaterThan(now);
    expect(winChance({ ...p, wickets: 4, legalBalls: 61 }, 20)).toBeLessThan(now);
  });

  it('is ready quickly enough for a phone', () => {
    const t = performance.now();
    winChance({ innings: 1, runs: 0, wickets: 0, legalBalls: 0, target: null }, 19); // not worked out yet
    const ms = performance.now() - t;
    console.log(`all positions of a 19-over match: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
  });
});
