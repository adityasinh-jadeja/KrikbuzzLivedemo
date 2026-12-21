import { describe, expect, it } from 'vitest';
import {
  applyDelivery, newMatch, oversText, replayCycle, runRate,
  type BallRecord, type Delivery, type MatchState, type Player, type Squads,
} from '../src/cricket/engine.js';
import { randomDelivery, seededRng } from '../src/cricket/outcomes.js';
import { buildScorecard } from '../src/cricket/scorecard.js';

function squads(): Squads {
  const make = (team: 'A' | 'B', base: number): Player[] =>
    Array.from({ length: 11 }, (_, i) => ({ id: base + i + 1, team, name: `${team}${i + 1}`, battingOrder: i + 1 }));
  return { A: make('A', 0), B: make('B', 100) };
}

const runs = (n: number): Delivery => ({ runsBat: n, extrasType: null, extrasRuns: 0, wicketType: null });
const wide = (extra = 1): Delivery => ({ runsBat: 0, extrasType: 'wide', extrasRuns: extra, wicketType: null });
const noBall = (bat = 0): Delivery => ({ runsBat: bat, extrasType: 'noball', extrasRuns: 1, wicketType: null });
const bye = (n: number): Delivery => ({ runsBat: 0, extrasType: 'bye', extrasRuns: n, wicketType: null });
const out: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: 'bowled' };

function play(state: MatchState, deliveries: Delivery[]) {
  const records: BallRecord[] = [];
  for (const d of deliveries) {
    const r = applyDelivery(state, d);
    records.push(r.record);
    state = r.state;
  }
  return { state, records };
}

describe('overs and run rate', () => {
  it('formats overs from legal balls only', () => {
    expect(oversText(0)).toBe('0.0');
    expect(oversText(5)).toBe('0.5');
    expect(oversText(6)).toBe('1.0');
    expect(oversText(87)).toBe('14.3');
  });

  it('computes run rate per 6 legal balls', () => {
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(12, 6)).toBe(12);
    expect(runRate(87, 87)).toBe(6);
    expect(runRate(10, 4)).toBe(15);
  });
});

describe('applyDelivery', () => {
  it('wides and no-balls add runs but not a legal ball', () => {
    const { records, state } = play(newMatch(1, 20, squads()), [wide(), noBall(4), runs(1)]);
    expect(records.map((r) => r.isLegal)).toEqual([false, false, true]);
    expect(records.map((r) => r.ballInOver)).toEqual([1, 1, 1]);
    expect(state.current.runs).toBe(1 + 5 + 1);
    expect(state.current.legalBalls).toBe(1);
  });

  it('rotates strike on odd runs and at the end of the over', () => {
    const s = newMatch(1, 20, squads());
    const [a1, a2] = [s.squads.A[0].id, s.squads.A[1].id];
    const { records, state } = play(s, [runs(1), runs(0), runs(0), runs(0), runs(0), runs(0)]);
    expect(records[0].batterId).toBe(a1);
    expect(records[1].batterId).toBe(a2);
    // A single then five dots: a2 kept strike, the over end swaps it back to a1.
    expect(state.current.strikerId).toBe(a1);
  });

  it('byes rotate strike but are not off the bat', () => {
    const s = newMatch(1, 20, squads());
    const { state, records } = play(s, [bye(1)]);
    expect(records[0].runsBat).toBe(0);
    expect(state.current.strikerId).toBe(s.squads.A[1].id);
  });

  it('brings in the next batter at the dismissed end', () => {
    const s = newMatch(1, 20, squads());
    const { state, records } = play(s, [out]);
    expect(records[0].dismissedId).toBe(s.squads.A[0].id);
    expect(state.current.strikerId).toBe(s.squads.A[2].id);
    expect(state.current.wickets).toBe(1);
  });

  it('rotates bowlers each over, never the same twice in a row', () => {
    const { records } = play(newMatch(1, 20, squads()), Array.from({ length: 36 }, () => runs(0)));
    const byOver = new Map(records.map((r) => [r.over, r.bowlerId]));
    for (let o = 2; o <= 6; o++) expect(byOver.get(o)).not.toBe(byOver.get(o - 1));
  });

  it('ends the innings after the last over and sets the target', () => {
    const { state, records } = play(newMatch(1, 1, squads()), Array.from({ length: 6 }, () => runs(2)));
    expect(records.at(-1)!.totalRuns).toBe(12);
    expect(state.current.innings).toBe(2);
    expect(state.current.target).toBe(13);
    expect(state.current.battingTeam).toBe('B');
  });

  it('ends the innings when all out', () => {
    const { state } = play(newMatch(1, 20, squads()), Array.from({ length: 10 }, () => out));
    expect(state.current.innings).toBe(2);
    expect(state.firstInningsRuns).toBe(0);
  });

  it('ends the match when the target is chased', () => {
    const first = play(newMatch(1, 1, squads()), Array.from({ length: 6 }, () => runs(1))); // 6 runs
    const { state } = play(first.state, [runs(6), runs(1)]);
    expect(state.done).toBe(true);
    expect(state.result).toEqual({ winner: 'B', by: 'wickets', margin: 10 });
  });

  it('declares a win by runs when the chase falls short', () => {
    const first = play(newMatch(1, 1, squads()), Array.from({ length: 6 }, () => runs(4))); // 24
    const { state } = play(first.state, Array.from({ length: 6 }, () => runs(1)));
    expect(state.result).toEqual({ winner: 'A', by: 'runs', margin: 18 });
  });

  it('rejects impossible deliveries', () => {
    const s = newMatch(1, 20, squads());
    expect(() => applyDelivery(s, { runsBat: 2, extrasType: 'wide', extrasRuns: 1, wicketType: null })).toThrow();
    expect(() => applyDelivery(s, { runsBat: 0, extrasType: null, extrasRuns: 1, wicketType: null })).toThrow();
  });
});

describe('simulated match', () => {
  it('plays a full match to a result, with consistent totals', () => {
    const rng = seededRng(42);
    let state = newMatch(1, 20, squads());
    const records: BallRecord[] = [];
    while (!state.done && records.length < 1000) {
      const r = applyDelivery(state, randomDelivery(rng));
      records.push(r.record);
      state = r.state;
    }
    expect(state.done).toBe(true);
    for (const inn of [1, 2]) {
      const balls = records.filter((r) => r.innings === inn);
      const sum = balls.reduce((s, b) => s + b.runsBat + b.extrasRuns, 0);
      expect(balls.at(-1)!.totalRuns).toBe(sum);
      expect(balls.at(-1)!.legalBalls).toBe(balls.filter((b) => b.isLegal).length);
      expect(balls.at(-1)!.legalBalls).toBeLessThanOrEqual(120);
    }
  });

  it('replaying stored balls rebuilds the same state', () => {
    const rng = seededRng(7);
    let state = newMatch(3, 20, squads());
    const records: BallRecord[] = [];
    for (let i = 0; i < 150 && !state.done; i++) {
      const r = applyDelivery(state, randomDelivery(rng));
      records.push(r.record);
      state = r.state;
    }
    const rebuilt = replayCycle(3, 20, squads(), records);
    expect(rebuilt.current).toEqual(state.current);
    expect(rebuilt.firstInningsRuns).toBe(state.firstInningsRuns);
  });
});

describe('buildScorecard', () => {
  it('splits extras, charges the bowler correctly and tracks batters', () => {
    const sq = squads();
    const players = new Map([...sq.A, ...sq.B].map((p) => [p.id, p]));
    const { records } = play(newMatch(1, 20, sq), [runs(4), wide(), noBall(6), bye(1), out, runs(1)]);
    const [card] = buildScorecard(records, players);
    expect(card.runs).toBe(4 + 1 + 7 + 1 + 0 + 1);
    expect(card.extras).toEqual({ wides: 1, noBalls: 1, byes: 1, legByes: 0, total: 3 });
    expect(card.overs).toBe('0.4');
    expect(card.wickets).toBe(1);
    const bowler = card.bowling[0];
    expect(bowler.runs).toBe(4 + 1 + 7 + 0 + 1); // byes not charged
    expect(bowler.wickets).toBe(1);
    expect(bowler.legalBalls).toBe(4);
    const opener = card.batting.find((b) => b.playerId === sq.A[0].id)!;
    expect(opener).toMatchObject({ runs: 10, balls: 3, fours: 1, sixes: 1 }) // four, no-ball six, bye;
    expect(card.fallOfWickets).toHaveLength(1);
  });
});
