import {
  bowlerFor, nextPosition, replayCycle,
  type BallRecord, type MatchState, type Player, type Squads,
} from '../../server/src/cricket/engine.js';
import { endsOver } from '../../server/src/cricket/predictions.js';
import { buildScorecard, type BowlerLine, type InningsCard } from '../../server/src/cricket/scorecard.js';
import type { Ball, CommentaryLine, MatchDetail } from './api.js';

// The page runs the server's own scoring rules over the balls it has received,
// so the board, the feed and the scorecard always agree with each other.

export interface MatchView {
  detail: MatchDetail;
  balls: Ball[]; // the current match only
  previousResult: string | null;
}

export type Action = { type: 'load'; detail: MatchDetail } | { type: 'balls'; balls: Ball[] } | { type: 'commentary'; lines: CommentaryLine[] };

export function reduce(view: MatchView | null, action: Action): MatchView | null {
  if (action.type === 'load') return { detail: action.detail, balls: [], previousResult: null };
  if (!view) return view;
  if (action.type === 'commentary') {
    const lines = new Map(action.lines.map(({ seq, text, source }) => [seq, { text, source }]));
    return { ...view, balls: view.balls.map((b) => (lines.has(b.seq) ? { ...b, commentary: lines.get(b.seq)! } : b)) };
  }
  const next = { ...view, balls: [...view.balls] };
  for (const ball of action.balls) {
    const last = next.balls.at(-1);
    if (last && ball.seq <= last.seq) continue;
    if (last && ball.cycle !== last.cycle) {
      const state = replay(next.detail, next.balls);
      next.previousResult = resultText(next.detail, state);
      next.balls = [];
    }
    next.balls.push(ball);
  }
  return next;
}

export interface Derived {
  state: MatchState;
  cards: InningsCard[];
  names: { A: string; B: string };
  result: string | null;
  striker: string | null;
  nonStriker: string | null;
  bowler: { name: string; line: BowlerLine | null } | null;
  /** The over being bowled, or the one just finished. */
  thisOver: { number: number; balls: Ball[] };
}

const squadsOf = (d: MatchDetail): Squads => {
  const side = (team: 'A' | 'B', name: string): Player[] =>
    (d.squads[name] ?? []).map((p, i) => ({ id: p.id, name: p.name, team, battingOrder: i + 1 }));
  return { A: side('A', d.teamA), B: side('B', d.teamB) };
};

const legalBalls = (overs: string) => {
  const [o, b] = overs.split('.').map(Number);
  return o * 6 + b;
};

const toRecord = (b: Ball): BallRecord => ({
  cycle: b.cycle,
  innings: b.innings,
  over: b.over,
  ballInOver: b.ballInOver,
  batterId: b.batter.id,
  nonStrikerId: b.nonStriker.id,
  bowlerId: b.bowler.id,
  runsBat: b.runsBat,
  extrasType: b.extras?.type ?? null,
  extrasRuns: b.extras?.runs ?? 0,
  isLegal: b.isLegal,
  wicketType: b.wicket?.type ?? null,
  dismissedId: b.wicket?.playerId ?? null,
  totalRuns: b.score.runs,
  totalWickets: b.score.wickets,
  legalBalls: legalBalls(b.score.overs),
  target: b.score.target,
});

const replay = (d: MatchDetail, balls: Ball[]) =>
  replayCycle(balls[0]?.cycle ?? d.cycle, d.oversPerInnings, squadsOf(d), balls.map(toRecord));

function resultText(d: MatchDetail, state: MatchState): string | null {
  const r = state.result;
  if (!r) return null;
  if (!r.winner) return 'Match tied';
  const unit = r.by === 'runs' ? 'run' : 'wicket';
  return `${r.winner === 'A' ? d.teamA : d.teamB} won by ${r.margin} ${unit}${r.margin === 1 ? '' : 's'}`;
}

export function derive({ detail, balls }: MatchView): Derived {
  const squads = squadsOf(detail);
  const players = new Map([...squads.A, ...squads.B].map((p) => [p.id, p]));
  const state = replay(detail, balls);
  const cards = buildScorecard(balls.map(toRecord), players);
  const name = (id: number) => players.get(id)?.name ?? '';
  const inn = state.current;
  const { over } = nextPosition(inn);
  const last = balls.at(-1);

  let bowler: Derived['bowler'] = null;
  if (!state.done) {
    const p = bowlerFor(state, over);
    const card = cards.find((c) => c.innings === inn.innings);
    bowler = { name: p.name, line: card?.bowling.find((b) => b.playerId === p.id) ?? null };
  }
  return {
    state,
    cards,
    names: { A: detail.teamA, B: detail.teamB },
    result: resultText(detail, state),
    striker: state.done ? null : name(inn.strikerId),
    nonStriker: state.done ? null : name(inn.nonStrikerId),
    bowler,
    thisOver: {
      number: last?.over ?? 1,
      balls: last ? balls.filter((b) => b.innings === last.innings && b.over === last.over) : [],
    },
  };
}

export type Tone = 'plain' | 'boundary' | 'wicket' | 'extra';

/** The mark a scorer would write for this ball, plus what it says in words. */
export function mark(b: Ball): { text: string; tone: Tone; words: string } {
  const total = b.runsBat + (b.extras?.runs ?? 0);
  const runs = (n: number) => `${n} run${n === 1 ? '' : 's'}`;
  if (b.wicket) {
    const how = { bowled: 'bowled', caught: 'caught', lbw: 'lbw', runout: 'run out', stumped: 'stumped' }[b.wicket.type];
    const plus = total ? `, ${runs(total)} added` : '';
    return { text: total ? `W${total}` : 'W', tone: 'wicket', words: `Out! ${b.wicket.playerName}, ${how}${plus}` };
  }
  if (b.extras) {
    const short = { wide: 'wd', noball: 'nb', bye: 'b', legbye: 'lb' }[b.extras.type];
    const long = { wide: 'Wide', noball: 'No-ball', bye: 'Byes', legbye: 'Leg byes' }[b.extras.type];
    return { text: `${total}${short}`, tone: b.runsBat >= 4 ? 'boundary' : 'extra', words: `${long}, ${runs(total)}` };
  }
  if (b.runsBat === 4) return { text: '4', tone: 'boundary', words: 'Four' };
  if (b.runsBat === 6) return { text: '6', tone: 'boundary', words: 'Six' };
  return { text: b.runsBat ? String(b.runsBat) : '•', tone: 'plain', words: b.runsBat ? runs(b.runsBat) : 'No run' };
}

export interface OverGroup { key: string; innings: 1 | 2; over: number; runs: number; wickets: number; bowler: string; balls: Ball[] }

/** Whether the over is complete, by six legal balls or the innings ending. */
export const overFinished = (o: OverGroup): boolean => endsOver(toRecord(o.balls[0]));

/** Groups balls into overs, newest over first and newest ball first. */
export function byOver(balls: Ball[]): OverGroup[] {
  const groups: OverGroup[] = [];
  for (const b of balls) {
    const key = `${b.cycle}-${b.innings}-${b.over}`;
    let g = groups.at(-1);
    if (g?.key !== key) {
      g = { key, innings: b.innings, over: b.over, runs: 0, wickets: 0, bowler: b.bowler.name, balls: [] };
      groups.push(g);
    }
    g.runs += b.runsBat + (b.extras?.runs ?? 0);
    g.wickets += b.wicket ? 1 : 0;
    g.balls.unshift(b);
  }
  return groups.reverse();
}
