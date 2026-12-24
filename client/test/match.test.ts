import { describe, expect, it } from 'vitest';
import { applyDelivery, newMatch, type Player, type Squads } from '../../server/src/cricket/engine.js';
import { randomDelivery, seededRng } from '../../server/src/cricket/outcomes.js';
import { toBallMessage } from '../../server/src/match/messages.js';
import type { Ball, MatchDetail } from '../src/api.js';
import { byOver, caughtUp, derive, mark, reduce, swing, worm, wormAt, type MatchView } from '../src/match.js';

const side = (team: 'A' | 'B', from: number): Player[] =>
  Array.from({ length: 11 }, (_, i) => ({ id: from + i, team, name: `${team} Player${i + 1}`, battingOrder: i + 1 }));
const squads: Squads = { A: side('A', 1), B: side('B', 12) };
const players = new Map([...squads.A, ...squads.B].map((p) => [p.id, p]));
const names = { A: 'Blasters', B: 'Comets' };
const detail: MatchDetail = {
  id: 'demo', teamA: 'Blasters', teamB: 'Comets', status: 'live', cycle: 1, oversPerInnings: 5, lastSeq: 0, cycleStartSeq: 1,
  squads: { Blasters: squads.A, Comets: squads.B },
};

/** Plays a whole match on the server's engine, as the simulator does. */
function play(cycle: number, fromSeq: number) {
  const rng = seededRng(cycle * 7);
  let state = newMatch(cycle, 5, squads);
  const balls: Ball[] = [];
  while (!state.done) {
    const r = applyDelivery(state, randomDelivery(rng));
    state = r.state;
    balls.push(toBallMessage('demo', fromSeq + balls.length, new Date(0), r.record, players, names));
  }
  return { state, balls };
}
const start = reduce(null, { type: 'load', detail })!;
const add = (view: MatchView, balls: Ball[]) => reduce(view, { type: 'balls', balls })!;

describe('match view', () => {
  it('waits for the balls bowled before the page opened, so no old score flashes up', () => {
    const { balls } = play(1, 1);
    const late = reduce(null, { type: 'load', detail: { ...detail, lastSeq: 10 } })!;
    expect(caughtUp(late)).toBe(false);
    expect(caughtUp(add(late, balls.slice(0, 9)))).toBe(false);
    expect(caughtUp(add(late, balls.slice(0, 10)))).toBe(true);
    expect(caughtUp(start)).toBe(true); // nothing bowled yet, so there is nothing to wait for
  });

  it('matches the server after every ball of a full match', () => {
    const { balls } = play(1, 1);
    let view = start;
    for (const b of balls) {
      view = add(view, [b]);
      const card = derive(view).cards.find((c) => c.innings === b.innings)!;
      expect([card.runs, card.wickets, card.overs]).toEqual([b.score.runs, b.score.wickets, b.score.overs]);
      expect(card.batting.reduce((n, x) => n + x.runs, 0) + card.extras.total).toBe(b.score.runs);
    }
  });

  it('names the batter and bowler who take the next ball', () => {
    const { balls } = play(1, 1);
    for (let i = 1; i < balls.length; i++) {
      if (balls[i].innings !== balls[i - 1].innings) continue;
      const d = derive(add(start, balls.slice(0, i)));
      expect([d.striker, d.nonStriker, d.bowler?.name]).toEqual([balls[i].batter.name, balls[i].nonStriker.name, balls[i].bowler.name]);
    }
  });

  it('adds commentary to its own ball and ignores lines for balls it does not have', () => {
    const view = add(start, play(1, 1).balls.slice(0, 3));
    const line = { text: 'A quiet start.', source: 'ai' as const };
    const next = reduce(view, { type: 'commentary', lines: [{ seq: 2, ...line }, { seq: 900, ...line }] })!;
    expect(next.balls.map((b) => b.commentary)).toEqual([null, line, null]);
  });

  it('ignores repeated balls and moves on to the next match', () => {
    const one = play(1, 1);
    const two = play(2, one.balls.length + 1);
    let view = add(start, one.balls);
    view = add(view, one.balls.slice(-3));
    expect(view.balls).toHaveLength(one.balls.length);
    const result = derive(view).result;
    expect(result).toMatch(/won by|tied/);
    view = add(view, two.balls.slice(0, 4));
    expect(view.balls).toHaveLength(4);
    expect(view.previousResult).toBe(result);
  });

  it('works before the first ball', () => {
    const d = derive(start);
    expect(d.cards).toEqual([]);
    expect(d.striker).toBe('A Player1');
  });

  it('groups overs newest first without losing runs', () => {
    const { balls } = play(1, 1);
    const overs = byOver(balls);
    expect(overs[0].balls[0].seq).toBe(balls.at(-1)!.seq);
    expect(overs.flatMap((o) => o.balls)).toHaveLength(balls.length);
  });

  it('draws each innings as a running total that ends on the scorecard total', () => {
    const { balls } = play(1, 1);
    const { cards } = derive(add(start, balls));
    for (const card of cards) {
      const points = worm(balls, card.innings);
      expect(points[0]).toMatchObject({ at: 0, runs: 0 });
      expect(points.at(-1)).toMatchObject({ at: card.legalBalls / 6, runs: card.runs, wickets: card.wickets });
      expect(points.filter((p) => p.out)).toHaveLength(card.wickets);
      expect(wormAt(points, 1).runs).toBe(card.overRuns[0].runs); // the total after one over is that over's runs
      expect(wormAt(points, 99)).toEqual(points.at(-1));
    }
  });

  it('marks balls the way a scorer does', () => {
    const base = play(1, 1).balls[0];
    const m = (b: Partial<Ball>) => mark({ ...base, runsBat: 0, extras: null, wicket: null, ...b }).text;
    expect(m({})).toBe('•');
    expect(m({ runsBat: 4 })).toBe('4');
    expect(m({ extras: { type: 'wide', runs: 1 } })).toBe('1wd');
    expect(m({ runsBat: 6, extras: { type: 'noball', runs: 1 } })).toBe('7nb');
    expect(m({ wicket: { type: 'bowled', playerId: 1, playerName: 'x' } })).toBe('W');
  });

  it('starts level, ends with the winner on 100, and counts the striker against the bowler', () => {
    const { balls, state } = play(1, 1);
    expect(derive(start).chance).toBeCloseTo(0.5, 1);
    const end = derive(add(start, balls));
    const battingWon = state.result!.winner === state.current.battingTeam;
    expect(end.chance).toBe(state.result!.winner === null ? 0.5 : battingWon ? 1 : 0);

    for (let i = 1; i < balls.length; i++) {
      const { faceToFace } = derive(add(start, balls.slice(0, i)));
      const met = balls.slice(0, i).filter((b) => b.innings === balls[i].innings && b.batter.id === balls[i].batter.id && b.bowler.id === balls[i].bowler.id);
      expect(faceToFace?.runs).toBe(met.reduce((n, b) => n + b.runsBat, 0));
    }
  });

  it('says how far each ball moved the win chance', () => {
    const { balls } = play(1, 1);
    const overs = detail.oversPerInnings;
    for (const innings of [1, 2]) {
      const own = balls.filter((b) => b.innings === innings);
      const from = derive(add(start, balls.slice(0, balls.indexOf(own[0])))).chance;
      const to = innings === 1 ? 1 - derive(add(start, own)).chance : derive(add(start, balls)).chance;
      const moved = own.reduce((n, b) => n + swing(balls, b.seq, overs), 0) / 100;
      expect(Math.abs(moved - (to - from))).toBeLessThan(0.005 * own.length + 0.001); // each one is rounded
    }
    const wicket = balls.find((b) => b.wicket)!;
    expect(swing(balls, wicket.seq, overs)).toBeLessThanOrEqual(0);
  });
});
