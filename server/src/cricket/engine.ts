// Pure cricket rules: applies one delivery to the match state. No I/O here,
// so the simulator, the replay on restart and the tests all share one source of truth.

export type Team = 'A' | 'B';
export type ExtrasType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped';

export interface Player {
  id: number;
  team: Team;
  name: string;
  battingOrder: number; // 1..11
}

export interface Squads {
  A: Player[]; // sorted by batting order
  B: Player[];
}

/** What happened on a delivery, decided by the simulator. */
export interface Delivery {
  runsBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  wicketType: WicketType | null;
  /** Who is out, when wicketType is set. Defaults to the striker. */
  dismissed?: 'striker' | 'nonStriker';
}

/** A delivery placed in the match, with the innings totals after it. */
export interface BallRecord {
  cycle: number;
  innings: 1 | 2;
  over: number; // 1-based
  ballInOver: number; // 1..6
  batterId: number;
  nonStrikerId: number;
  bowlerId: number;
  runsBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  isLegal: boolean;
  wicketType: WicketType | null;
  dismissedId: number | null;
  totalRuns: number;
  totalWickets: number;
  legalBalls: number;
  target: number | null;
}

export interface InningsState {
  innings: 1 | 2;
  battingTeam: Team;
  runs: number;
  wickets: number;
  legalBalls: number;
  strikerId: number;
  nonStrikerId: number;
  nextBatterIndex: number; // index into the batting squad of the next batter in
  target: number | null;
  complete: boolean;
}

export interface MatchState {
  cycle: number;
  oversPerInnings: number;
  squads: Squads;
  firstBatting: Team;
  current: InningsState;
  firstInningsRuns: number | null;
  done: boolean;
  result: MatchResult | null;
}

export interface MatchResult {
  winner: Team | null; // null = tie
  by: 'runs' | 'wickets' | null;
  margin: number;
}

export const BOWLERS_PER_TEAM = 5;

export function otherTeam(team: Team): Team {
  return team === 'A' ? 'B' : 'A';
}

/** Team A bats first in odd cycles, team B in even ones, so the demo varies. */
export function firstBattingFor(cycle: number): Team {
  return cycle % 2 === 1 ? 'A' : 'B';
}

function newInnings(innings: 1 | 2, battingTeam: Team, squads: Squads, target: number | null): InningsState {
  const batting = squads[battingTeam];
  return {
    innings,
    battingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: batting[0].id,
    nonStrikerId: batting[1].id,
    nextBatterIndex: 2,
    target,
    complete: false,
  };
}

export function newMatch(cycle: number, oversPerInnings: number, squads: Squads): MatchState {
  if (squads.A.length < 11 || squads.B.length < 11) throw new Error('Each squad needs 11 players');
  const firstBatting = firstBattingFor(cycle);
  return {
    cycle,
    oversPerInnings,
    squads,
    firstBatting,
    current: newInnings(1, firstBatting, squads, null),
    firstInningsRuns: null,
    done: false,
    result: null,
  };
}

/** The over (1-based) and ball number the next delivery will carry. */
export function nextPosition(inn: InningsState): { over: number; ballInOver: number } {
  return { over: Math.floor(inn.legalBalls / 6) + 1, ballInOver: (inn.legalBalls % 6) + 1 };
}

/** The last 5 in the batting order bowl, in rotation, so no one bowls two overs in a row. */
export function bowlerFor(state: MatchState, over: number): Player {
  const bowling = state.squads[otherTeam(state.current.battingTeam)];
  const bowlers = bowling.slice(-BOWLERS_PER_TEAM);
  return bowlers[(over - 1) % bowlers.length];
}

export function isLegalDelivery(extrasType: ExtrasType | null): boolean {
  return extrasType !== 'wide' && extrasType !== 'noball';
}

export function oversText(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

function validate(d: Delivery): void {
  if (d.runsBat < 0 || d.extrasRuns < 0) throw new Error('Runs cannot be negative');
  if (d.extrasType === 'wide' && d.runsBat !== 0) throw new Error('A wide cannot have runs off the bat');
  if ((d.extrasType === 'wide' || d.extrasType === 'noball') && d.extrasRuns < 1) {
    throw new Error('Wides and no-balls carry at least 1 extra run');
  }
  if ((d.extrasType === 'bye' || d.extrasType === 'legbye') && d.runsBat !== 0) {
    throw new Error('Byes and leg-byes have no runs off the bat');
  }
  if (d.extrasType === null && d.extrasRuns !== 0) throw new Error('Extra runs need an extras type');
}

/**
 * Applies one delivery. Returns the stored record and the new state.
 * The input state is never mutated.
 */
export function applyDelivery(state: MatchState, d: Delivery): { record: BallRecord; state: MatchState } {
  if (state.done) throw new Error('Match is over');
  validate(d);
  const inn = { ...state.current };
  const { over, ballInOver } = nextPosition(inn);
  const bowler = bowlerFor(state, over);
  const isLegal = isLegalDelivery(d.extrasType);

  const strikerBefore = inn.strikerId;
  const nonStrikerBefore = inn.nonStrikerId;

  inn.runs += d.runsBat + d.extrasRuns;
  if (isLegal) inn.legalBalls += 1;

  // Runs physically run decide strike: off the bat, byes/leg-byes, and extra wides beyond the first.
  const ran =
    d.runsBat +
    (d.extrasType === 'bye' || d.extrasType === 'legbye' ? d.extrasRuns : 0) +
    (d.extrasType === 'wide' ? d.extrasRuns - 1 : 0);
  if (ran % 2 === 1) [inn.strikerId, inn.nonStrikerId] = [inn.nonStrikerId, inn.strikerId];

  let dismissedId: number | null = null;
  if (d.wicketType) {
    dismissedId = d.dismissed === 'nonStriker' ? nonStrikerBefore : strikerBefore;
    inn.wickets += 1;
    const batting = state.squads[inn.battingTeam];
    if (inn.wickets < 10 && inn.nextBatterIndex < batting.length) {
      const incoming = batting[inn.nextBatterIndex].id;
      inn.nextBatterIndex += 1;
      // The new batter takes the dismissed batter's end.
      if (inn.strikerId === dismissedId) inn.strikerId = incoming;
      else inn.nonStrikerId = incoming;
    }
  }

  // End of a legal over: batters swap ends.
  const overEnded = isLegal && inn.legalBalls % 6 === 0;
  if (overEnded) [inn.strikerId, inn.nonStrikerId] = [inn.nonStrikerId, inn.strikerId];

  const allOut = inn.wickets >= 10;
  const oversDone = inn.legalBalls >= state.oversPerInnings * 6;
  const chased = inn.target !== null && inn.runs >= inn.target;
  inn.complete = allOut || oversDone || chased;

  const record: BallRecord = {
    cycle: state.cycle,
    innings: inn.innings,
    over,
    ballInOver,
    batterId: strikerBefore,
    nonStrikerId: nonStrikerBefore,
    bowlerId: bowler.id,
    runsBat: d.runsBat,
    extrasType: d.extrasType,
    extrasRuns: d.extrasRuns,
    isLegal,
    wicketType: d.wicketType,
    dismissedId,
    totalRuns: inn.runs,
    totalWickets: inn.wickets,
    legalBalls: inn.legalBalls,
    target: inn.target,
  };

  let next: MatchState = { ...state, current: inn };
  if (inn.complete) next = closeInnings(next);
  return { record, state: next };
}

function closeInnings(state: MatchState): MatchState {
  const inn = state.current;
  if (inn.innings === 1) {
    const second = newInnings(2, otherTeam(inn.battingTeam), state.squads, inn.runs + 1);
    return { ...state, firstInningsRuns: inn.runs, current: second };
  }
  const chasing = inn.battingTeam;
  const defending = otherTeam(chasing);
  const target = inn.target ?? 0;
  let result: MatchResult;
  if (inn.runs >= target) {
    result = { winner: chasing, by: 'wickets', margin: 10 - inn.wickets };
  } else if (inn.runs === target - 1) {
    result = { winner: null, by: null, margin: 0 };
  } else {
    result = { winner: defending, by: 'runs', margin: target - 1 - inn.runs };
  }
  return { ...state, done: true, result };
}

/** Rebuilds the state of a cycle from its stored balls, e.g. after a restart. */
export function replayCycle(
  cycle: number,
  oversPerInnings: number,
  squads: Squads,
  balls: Pick<BallRecord, 'runsBat' | 'extrasType' | 'extrasRuns' | 'wicketType' | 'dismissedId' | 'batterId'>[],
): MatchState {
  let state = newMatch(cycle, oversPerInnings, squads);
  for (const b of balls) {
    if (state.done) break;
    const dismissed = b.wicketType ? (b.dismissedId === b.batterId ? 'striker' : 'nonStriker') : undefined;
    state = applyDelivery(state, {
      runsBat: b.runsBat,
      extrasType: b.extrasType,
      extrasRuns: b.extrasRuns,
      wicketType: b.wicketType,
      dismissed,
    }).state;
  }
  return state;
}
