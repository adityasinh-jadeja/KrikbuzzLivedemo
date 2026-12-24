import { BALL_ODDS } from './outcomes.js';

// The chance of winning from any point in a match, worked out exactly rather than by playing sample matches.
// Every ball has the same odds whoever is batting, so a position is only balls left, wickets left and runs.
// Working back from the last ball gives every position its chance, and the same answer to every fan.

const WICKETS = 10;

export interface Position { innings: 1 | 2; runs: number; wickets: number; legalBalls: number; target: number | null }

/** Chances for each [balls left][wickets left][runs], found from how an innings can end. */
function solve(balls: number, most: number, ended: (runs: number) => number, past: number): Float64Array[][] {
  const blank = () => new Float64Array(most + 1);
  const finished = blank().map((_, runs) => ended(runs));
  const table: Float64Array[][] = [];
  for (let b = 0; b <= balls; b++) {
    table.push([finished]);
    for (let w = 1; w <= WICKETS; w++) {
      const row = b === 0 ? finished : blank();
      table[b].push(row);
      // Highest total first: a wide or no-ball adds runs without using up a ball.
      for (let r = most; b > 0 && r >= 0; r--) {
        let chance = 0;
        for (const o of BALL_ODDS) {
          const to = r + o.runs;
          const next = o.legal ? table[b - 1][o.wicket ? w - 1 : w] : row;
          chance += o.chance * (to > most ? past : next[to]);
        }
        row[r] = chance;
      }
    }
  }
  return table;
}

function build(overs: number) {
  const balls = overs * 6;
  const most = Math.max(60, overs * 20); // no innings gets near 20 an over
  // The chase counts down: index `most` means the target is reached, `most - 1` means the scores are level.
  const chase = solve(balls, most, (r) => (r === most ? 1 : r === most - 1 ? 0.5 : 0), 1);
  for (const byWickets of chase) for (const row of byWickets) row[most] = 1;
  const chasing = (ballsLeft: number, wicketsLeft: number, needed: number) =>
    needed <= 0 ? 1 : needed > most ? 0 : chase[ballsLeft][wicketsLeft][most - needed];
  const setting = solve(balls, most, (r) => 1 - chasing(balls, WICKETS, r + 1), 1);
  return { balls, most, chasing, setting };
}

const built = new Map<number, ReturnType<typeof build>>();

/** The batting side's chance of winning, from 0 to 1. A tie counts as half. */
export function winChance(p: Position, oversPerInnings: number): number {
  let tables = built.get(oversPerInnings);
  if (!tables) built.set(oversPerInnings, (tables = build(oversPerInnings)));
  const ballsLeft = tables.balls - p.legalBalls;
  const wicketsLeft = WICKETS - p.wickets;
  if (p.target !== null) return tables.chasing(ballsLeft, wicketsLeft, p.target - p.runs);
  return tables.setting[ballsLeft][wicketsLeft][Math.min(p.runs, tables.most)];
}
