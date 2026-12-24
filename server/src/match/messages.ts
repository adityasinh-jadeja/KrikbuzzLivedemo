import { oversText, runRate, type BallRecord, type ExtrasType, type Player, type WicketType } from '../cricket/engine.js';

/** One delivery as clients see it, on the WebSocket and from GET /balls. */
export interface BallMessage {
  type: 'ball';
  matchId: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsBat: number;
  extras: { type: ExtrasType; runs: number } | null;
  wicket: { type: WicketType; playerId: number; playerName: string } | null;
  batter: { id: number; name: string };
  nonStriker: { id: number; name: string };
  bowler: { id: number; name: string };
  battingTeam: string;
  score: { runs: number; wickets: number; overs: string; runRate: number; target: number | null };
  createdAt: string;
  /** Follows a few seconds after the ball, so it is null on a live ball. */
  commentary: Commentary | null;
}

export interface Commentary { text: string; source: 'ai' | 'template' }

export interface BallRow {
  match_id: string;
  seq: string | number; // bigint comes back as a string from pg
  cycle: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batter_id: number;
  non_striker_id: number;
  bowler_id: number;
  runs_bat: number;
  extras_type: ExtrasType | null;
  extras_runs: number;
  is_legal: boolean;
  wicket_type: WicketType | null;
  dismissed_id: number | null;
  total_runs: number;
  total_wickets: number;
  legal_balls: number;
  target: number | null;
  created_at: Date;
  comment_text?: string | null;
  comment_source?: Commentary['source'] | null;
}

export function rowCommentary(row: BallRow): Commentary | null {
  return row.comment_text ? { text: row.comment_text, source: row.comment_source ?? 'template' } : null;
}

export function rowToRecord(row: BallRow): BallRecord & { seq: number; createdAt: Date } {
  return {
    seq: Number(row.seq),
    createdAt: row.created_at,
    cycle: row.cycle,
    innings: row.innings as 1 | 2,
    over: row.over,
    ballInOver: row.ball_in_over,
    batterId: row.batter_id,
    nonStrikerId: row.non_striker_id,
    bowlerId: row.bowler_id,
    runsBat: row.runs_bat,
    extrasType: row.extras_type,
    extrasRuns: row.extras_runs,
    isLegal: row.is_legal,
    wicketType: row.wicket_type,
    dismissedId: row.dismissed_id,
    totalRuns: row.total_runs,
    totalWickets: row.total_wickets,
    legalBalls: row.legal_balls,
    target: row.target,
  };
}

export function toBallMessage(
  matchId: string,
  seq: number,
  createdAt: Date,
  r: BallRecord,
  players: Map<number, Player>,
  teamNames: { A: string; B: string },
  commentary: Commentary | null = null,
): BallMessage {
  const p = (id: number) => ({ id, name: players.get(id)?.name ?? `Player ${id}` });
  const battingTeam = players.get(r.batterId)?.team ?? 'A';
  return {
    type: 'ball',
    matchId,
    seq,
    cycle: r.cycle,
    innings: r.innings,
    over: r.over,
    ballInOver: r.ballInOver,
    isLegal: r.isLegal,
    runsBat: r.runsBat,
    extras: r.extrasType ? { type: r.extrasType, runs: r.extrasRuns } : null,
    wicket:
      r.wicketType && r.dismissedId !== null
        ? { type: r.wicketType, playerId: r.dismissedId, playerName: p(r.dismissedId).name }
        : null,
    batter: p(r.batterId),
    nonStriker: p(r.nonStrikerId),
    bowler: p(r.bowlerId),
    battingTeam: teamNames[battingTeam],
    score: {
      runs: r.totalRuns,
      wickets: r.totalWickets,
      overs: oversText(r.legalBalls),
      runRate: runRate(r.totalRuns, r.legalBalls),
      target: r.target,
    },
    createdAt: createdAt.toISOString(),
    commentary,
  };
}
