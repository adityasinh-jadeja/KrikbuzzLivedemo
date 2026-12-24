import { applyDelivery, newMatch, type BallRecord, type Delivery, type Player, type Squads } from '../src/cricket/engine.js';
import { randomDelivery, seededRng } from '../src/cricket/outcomes.js';
import { DEMO_MATCH } from '../src/db/seed.js';
import type { MatchSnapshot } from '../src/ai/facts.js';

const side = (team: 'A' | 'B', names: string[], from: number): Player[] =>
  names.map((name, i) => ({ id: from + i, team, name, battingOrder: i + 1 }));
const squads: Squads = { A: side('A', DEMO_MATCH.squadA, 1), B: side('B', DEMO_MATCH.squadB, 101) };

/** A match with no database: either the given deliveries, or `count` random ones. */
export function playMatch(balls: Delivery[] | number, overs = 20, rng = seededRng(7)): MatchSnapshot {
  let state = newMatch(1, overs, squads);
  const records: (BallRecord & { seq: number })[] = [];
  const total = typeof balls === 'number' ? balls : balls.length;
  for (let i = 0; i < total && !state.done; i++) {
    const r = applyDelivery(state, typeof balls === 'number' ? randomDelivery(rng) : balls[i]);
    state = r.state;
    records.push({ ...r.record, seq: 500 + i });
  }
  const teamNames = { A: DEMO_MATCH.teamA, B: DEMO_MATCH.teamB };
  const res = state.result;
  return {
    id: 'demo', teamNames, oversPerInnings: overs, state, balls: records,
    players: new Map([...squads.A, ...squads.B].map((p) => [p.id, p])),
    resultText: !res ? null : res.winner ? `${teamNames[res.winner]} won by ${res.margin} ${res.by}` : 'Match tied',
  };
}
