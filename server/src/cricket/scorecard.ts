import { oversText, runRate, type BallRecord, type Player, type Team, type WicketType } from './engine.js';

export interface BatterLine {
  playerId: number;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  howOut: WicketType | null;
  bowlerId: number | null;
}

export interface BowlerLine {
  playerId: number;
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsCard {
  innings: 1 | 2;
  battingTeam: Team;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  extras: { wides: number; noBalls: number; byes: number; legByes: number; total: number };
  batting: BatterLine[];
  bowling: BowlerLine[];
  fallOfWickets: { wicket: number; runs: number; overs: string; playerId: number; name: string }[];
  overRuns: { over: number; runs: number; complete: boolean }[];
}

/** Folds a cycle's balls into a full scorecard per innings. Pure and deterministic. */
export function buildScorecard(balls: BallRecord[], players: Map<number, Player>): InningsCard[] {
  const cards = new Map<number, InningsCard>();
  const batterMap = new Map<string, BatterLine>();
  const bowlerMap = new Map<string, BowlerLine>();
  const name = (id: number) => players.get(id)?.name ?? `Player ${id}`;

  const batter = (inn: number, id: number, card: InningsCard) => {
    const key = `${inn}:${id}`;
    let line = batterMap.get(key);
    if (!line) {
      line = { playerId: id, name: name(id), runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: null, bowlerId: null };
      batterMap.set(key, line);
      card.batting.push(line);
    }
    return line;
  };
  const bowler = (inn: number, id: number, card: InningsCard) => {
    const key = `${inn}:${id}`;
    let line = bowlerMap.get(key);
    if (!line) {
      line = { playerId: id, name: name(id), legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 };
      bowlerMap.set(key, line);
      card.bowling.push(line);
    }
    return line;
  };

  for (const b of balls) {
    let card = cards.get(b.innings);
    if (!card) {
      const battingTeam = players.get(b.batterId)?.team ?? 'A';
      card = {
        innings: b.innings, battingTeam, runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0,
        target: b.target, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
        batting: [], bowling: [], fallOfWickets: [], overRuns: [],
      };
      cards.set(b.innings, card);
    }
    // Both batters appear on the card as soon as they walk out.
    const striker = batter(b.innings, b.batterId, card);
    batter(b.innings, b.nonStrikerId, card);
    const bowl = bowler(b.innings, b.bowlerId, card);

    const total = b.runsBat + b.extrasRuns;
    card.runs = b.totalRuns;
    card.wickets = b.totalWickets;
    card.legalBalls = b.legalBalls;

    if (b.extrasType !== 'wide') striker.balls += 1; // a no-ball still counts as faced
    striker.runs += b.runsBat;
    if (b.runsBat === 4) striker.fours += 1;
    if (b.runsBat === 6) striker.sixes += 1;

    if (b.isLegal) bowl.legalBalls += 1;
    // Byes and leg-byes are not charged to the bowler.
    if (b.extrasType !== 'bye' && b.extrasType !== 'legbye') bowl.runs += total;

    switch (b.extrasType) {
      case 'wide': card.extras.wides += b.extrasRuns; break;
      case 'noball': card.extras.noBalls += b.extrasRuns; break;
      case 'bye': card.extras.byes += b.extrasRuns; break;
      case 'legbye': card.extras.legByes += b.extrasRuns; break;
    }

    if (b.wicketType && b.dismissedId !== null) {
      const out = batter(b.innings, b.dismissedId, card);
      out.out = true;
      out.howOut = b.wicketType;
      out.bowlerId = b.wicketType === 'runout' ? null : b.bowlerId;
      if (b.wicketType !== 'runout') bowl.wickets += 1;
      card.fallOfWickets.push({
        wicket: b.totalWickets, runs: b.totalRuns, overs: oversText(b.legalBalls),
        playerId: b.dismissedId, name: name(b.dismissedId),
      });
    }

    let overLine = card.overRuns.at(-1);
    if (!overLine || overLine.over !== b.over) {
      overLine = { over: b.over, runs: 0, complete: false };
      card.overRuns.push(overLine);
    }
    overLine.runs += total;
    if (b.isLegal && b.legalBalls % 6 === 0) overLine.complete = true;
  }

  for (const card of cards.values()) {
    card.overs = oversText(card.legalBalls);
    card.runRate = runRate(card.runs, card.legalBalls);
    card.extras.total = card.extras.wides + card.extras.noBalls + card.extras.byes + card.extras.legByes;
    for (const l of card.batting) l.strikeRate = l.balls ? Math.round((l.runs / l.balls) * 10000) / 100 : 0;
    for (const l of card.bowling) {
      l.overs = oversText(l.legalBalls);
      l.economy = runRate(l.runs, l.legalBalls);
    }
  }
  return [...cards.values()].sort((a, b) => a.innings - b.innings);
}
