import { nextPosition, type MatchState } from './engine.js';

// The prediction rules, shared by the server (which decides) and the page (which displays).

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const bucketFor = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

/** 10 for the right bucket, 3 for the one next to it, 0 otherwise. */
export function pointsFor(bucket: Bucket, runs: number): 0 | 3 | 10 {
  const distance = Math.abs(BUCKETS.indexOf(bucket) - BUCKETS.indexOf(bucketFor(runs)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export interface OverRef { innings: 1 | 2; over: number }

/** The next over nobody has bowled a ball of yet, or null when none is left in this match. */
export function firstOpenOver(state: MatchState, lastBall: OverRef | undefined): OverRef | null {
  if (state.done) return null;
  const { innings } = state.current;
  let { over } = nextPosition(state.current);
  // An over has started once any ball of it is bowled, including a wide.
  if (lastBall?.innings === innings && lastBall.over === over) over += 1;
  if (over <= state.oversPerInnings) return { innings, over };
  return innings === 1 ? { innings: 2, over: 1 } : null;
}

export function isOpen(state: MatchState, lastBall: OverRef | undefined, o: OverRef): boolean {
  const first = firstOpenOver(state, lastBall);
  if (!first || o.over < 1 || o.over > state.oversPerInnings) return false;
  return o.innings > first.innings || (o.innings === first.innings && o.over >= first.over);
}

/** True when this ball finishes its over: six legal balls, or the innings ended part-way. */
export function endsOver(b: {
  isLegal: boolean; ballInOver: number; totalRuns: number; totalWickets: number; target: number | null;
}): boolean {
  return (b.isLegal && b.ballInOver === 6) || b.totalWickets === 10 || (b.target !== null && b.totalRuns >= b.target);
}
