import { applyDelivery, newMatch, type Player, type Squads } from '../../server/src/cricket/engine.js';
import { randomDelivery, seededRng } from '../../server/src/cricket/outcomes.js';
import { toBallMessage } from '../../server/src/match/messages.js';
import type { Ball, MatchDetail } from '../src/api.js';

const side = (team: 'A' | 'B', from: number): Player[] =>
  Array.from({ length: 11 }, (_, i) => ({ id: from + i, team, name: `${team} Player${i + 1}`, battingOrder: i + 1 }));
export const squads: Squads = { A: side('A', 1), B: side('B', 12) };
export const players = new Map([...squads.A, ...squads.B].map((p) => [p.id, p]));
export const names = { A: 'Blasters', B: 'Comets' };
export const detail: MatchDetail = {
  id: 'demo', teamA: 'Blasters', teamB: 'Comets', status: 'live', cycle: 1, oversPerInnings: 5, lastSeq: 0, cycleStartSeq: 1,
  squads: { Blasters: squads.A, Comets: squads.B },
};

/** Plays a whole match on the server's engine, as the simulator does. */
export function play(cycle: number, fromSeq: number) {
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
