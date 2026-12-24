import { describe, expect, it } from 'vitest';
import { applyDelivery, newMatch, type Player, type Squads } from '../../server/src/cricket/engine.js';
import { randomDelivery, seededRng } from '../../server/src/cricket/outcomes.js';
import { toBallMessage } from '../../server/src/match/messages.js';
import type { Ball, MatchDetail } from '../src/api.js';
import { byOver, derive, mark, reduce, type MatchView } from '../src/match.js';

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

  it('marks balls the way a scorer does', () => {
    const base = play(1, 1).balls[0];
    const m = (b: Partial<Ball>) => mark({ ...base, runsBat: 0, extras: null, wicket: null, ...b }).text;
    expect(m({})).toBe('•');
    expect(m({ runsBat: 4 })).toBe('4');
    expect(m({ extras: { type: 'wide', runs: 1 } })).toBe('1wd');
    expect(m({ runsBat: 6, extras: { type: 'noball', runs: 1 } })).toBe('7nb');
    expect(m({ wicket: { type: 'bowled', playerId: 1, playerName: 'x' } })).toBe('W');
  });
});
