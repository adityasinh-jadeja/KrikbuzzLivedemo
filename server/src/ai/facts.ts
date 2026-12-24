import {
  bowlerFor, nextPosition, otherTeam, oversText, runRate,
  type BallRecord, type MatchState, type Player, type WicketType,
} from '../cricket/engine.js';
import { buildScorecard, type InningsCard } from '../cricket/scorecard.js';

/** A match as the AI features read it: stored balls and the state they add up to. */
export interface MatchSnapshot {
  id: string;
  teamNames: { A: string; B: string };
  oversPerInnings: number;
  players: Map<number, Player>;
  state: MatchState;
  balls: (BallRecord & { seq: number })[]; // the current match, in order
  resultText: string | null;
}

export type FactKey =
  | 'match' | 'score' | 'chase' | 'crease' | 'result' | 'lastBall' | 'lastWicket' | 'runRate'
  | 'total' | 'topScorer' | 'topBowler' | 'bestOver' | 'bestStand' | 'sixes' | 'fours' | 'other';
export interface Fact { key: FactKey; innings?: 1 | 2; text: string }

const HOW: Record<WicketType, string> = { bowled: 'bowled', caught: 'caught', lbw: 'lbw', runout: 'run out', stumped: 'stumped' };
const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** The items sharing the highest value, or none if that value is 0. */
function leaders<T>(items: T[], value: (t: T) => number): T[] {
  const best = Math.max(0, ...items.map(value));
  return best === 0 ? [] : items.filter((i) => value(i) === best);
}

/** One delivery in words, e.g. "6 runs" or "OUT, Karan Malhotra caught". */
export function outcome(b: BallRecord, name: (id: number) => string): string {
  const total = b.runsBat + b.extrasRuns;
  const extra = b.extrasType && { wide: 'wide', noball: 'no-ball', bye: 'byes', legbye: 'leg byes' }[b.extrasType];
  const runs = extra ? `${extra}, ${n(total, 'run')}` : total ? n(total, 'run') : 'no run';
  if (!b.wicketType || b.dismissedId === null) return runs;
  return `OUT, ${name(b.dismissedId)} ${HOW[b.wicketType]}${total ? ` (${runs})` : ''}`;
}

function inningsFacts(card: InningsCard, m: MatchSnapshot): Fact[] {
  const team = m.teamNames[card.battingTeam];
  const other = m.teamNames[otherTeam(card.battingTeam)];
  const name = (id: number) => m.players.get(id)?.name ?? `Player ${id}`;
  const inn = card.innings;
  const balls = m.balls.filter((b) => b.innings === inn);
  const facts: Fact[] = [];
  const add = (key: FactKey, text: string) => facts.push({ key, innings: inn, text: `Innings ${inn}, ${team} batting: ${text}` });

  add('total', `${team} ${card.runs}/${card.wickets} in ${card.overs} overs, run rate ${card.runRate}.`);
  const scorers = leaders(card.batting, (b) => b.runs);
  if (scorers.length) add('topScorer', `top scorer ${list(scorers.map((b) => `${b.name} with ${n(b.runs, 'run')} off ${n(b.balls, 'ball')}`))}.`);
  const most = Math.max(0, ...card.bowling.map((b) => b.wickets));
  const wicketTakers = card.bowling.filter((b) => most > 0 && b.wickets === most);
  const cheapest = Math.min(...wicketTakers.map((b) => b.runs));
  const bowlers = wicketTakers.filter((b) => b.runs === cheapest);
  if (bowlers.length) add('topBowler', `best bowling for ${other}: ${list(bowlers.map((b) => `${b.name} with ${n(b.wickets, 'wicket')} for ${n(b.runs, 'run')} in ${b.overs} overs`))}.`);
  const bigOvers = leaders(card.overRuns, (o) => o.runs);
  if (bigOvers.length) {
    add('bestOver', `most runs in an over: ${bigOvers[0].runs}, in over ${list(bigOvers.map((o) => `${o.over} bowled by ${name(balls.find((b) => b.over === o.over)!.bowlerId)}`))}.`);
  }

  // Partnerships: runs added between one wicket and the next.
  let start = 0;
  let from = 0;
  const stands: { wicket: number; runs: number; balls: number; pair: string[]; open: boolean }[] = [];
  balls.forEach((b, i) => {
    const lastBall = i === balls.length - 1;
    if (!b.wicketType && !lastBall) return;
    stands.push({
      wicket: b.wicketType ? b.totalWickets : b.totalWickets + 1,
      runs: b.totalRuns - start,
      balls: balls.slice(from, i + 1).filter((x) => x.extrasType !== 'wide').length,
      pair: [name(b.batterId), name(b.nonStrikerId)],
      open: !b.wicketType,
    });
    start = b.totalRuns;
    from = i + 1;
  });
  const bigStands = leaders(stands, (s) => s.runs);
  if (bigStands.length) add('bestStand', `biggest partnership: ${list(bigStands.map((s) => `${n(s.runs, 'run')} by ${s.pair.join(' and ')} for wicket ${s.wicket}`))}.`);

  for (const [key, field, word] of [['sixes', 'sixes', 'six'], ['fours', 'fours', 'four']] as const) {
    const total = card.batting.reduce((sum, b) => sum + b[field], 0);
    const top = leaders(card.batting, (b) => b[field]);
    add(key, total ? `${n(total, word, field)} hit in total. Most ${field}: ${list(top.map((b) => b.name))} with ${top[0][field]}.` : `no ${field} hit so far.`);
  }
  const x = card.extras;
  add('other', `${n(x.total, 'extra')}: ${n(x.wides, 'run')} from wides, ${x.noBalls} from no-balls, ${x.byes} from byes, ${x.legByes} from leg byes.`);
  add('other', `${n(balls.filter((b) => b.runsBat + b.extrasRuns === 0).length, 'dot ball')} so far.`);
  for (const b of card.batting) {
    const status = !b.out ? 'not out' : `out, ${HOW[b.howOut!]}${b.bowlerId ? `, bowler ${name(b.bowlerId)}` : ''}`;
    add('other', `${b.name} scored ${n(b.runs, 'run')} off ${n(b.balls, 'ball')} with ${n(b.fours, 'four')} and ${n(b.sixes, 'six', 'sixes')}, strike rate ${b.strikeRate}, ${status}.`);
  }
  const waiting = m.state.squads[card.battingTeam].filter((p) => !card.batting.some((b) => b.playerId === p.id));
  if (waiting.length) add('other', `yet to bat or did not bat: ${list(waiting.map((p) => p.name))}.`);
  for (const b of card.bowling) {
    add('other', `${b.name} bowled ${b.overs} overs for ${other}: ${n(b.wickets, 'wicket')} for ${n(b.runs, 'run')}, economy ${b.economy}.`);
  }
  card.fallOfWickets.forEach((w, i) => {
    const stand = stands[i];
    add('other', `wicket ${w.wicket} fell at ${w.runs} in ${w.overs} overs: ${w.name}. The partnership was ${n(stand.runs, 'run')} off ${n(stand.balls, 'ball')} by ${stand.pair.join(' and ')}.`);
  });
  const open = stands.find((s) => s.open);
  if (open && !inningsOver(card, m)) add('other', `current partnership: ${n(open.runs, 'run')} off ${n(open.balls, 'ball')}.`);
  for (const o of card.overRuns) {
    const its = balls.filter((b) => b.over === o.over);
    const wickets = its.filter((b) => b.wicketType).length;
    const last = its.at(-1)!;
    add('other', `over ${o.over}${o.complete ? '' : ' (not a full over)'} by ${name(its[0].bowlerId)}: ${n(o.runs, 'run')}, ${n(wickets, 'wicket')}, score after it ${last.totalRuns}/${last.totalWickets}. Balls: ${its.map((b) => `${name(b.batterId)} ${outcome(b, name)}`).join('; ')}.`);
  }
  return facts;
}

export function inningsOver(card: InningsCard, m: Pick<MatchSnapshot, 'oversPerInnings'>): boolean {
  return card.wickets >= 10 || card.legalBalls >= m.oversPerInnings * 6 || (card.target !== null && card.runs >= card.target);
}

/** Everything that can be said about the match, one statement each, all worked out from stored balls. */
export function buildFacts(m: MatchSnapshot): Fact[] {
  const { state, teamNames, balls } = m;
  const name = (id: number) => m.players.get(id)?.name ?? `Player ${id}`;
  const cards = buildScorecard(balls, m.players);
  const facts: Fact[] = [];
  const add = (key: FactKey, text: string) => facts.push({ key, text });
  const batting = teamNames[state.current.battingTeam];
  const first = teamNames[state.firstBatting];
  const inn = state.current;

  add('match', `${teamNames.A} are playing ${teamNames.B}, ${m.oversPerInnings} overs a side. ${first} batted first.`);
  if (!balls.length) add('score', 'The match has just started and no ball has been bowled yet.');
  else if (state.done) add('score', `The match is over. ${cards.map((c) => `${teamNames[c.battingTeam]} made ${c.runs}/${c.wickets} in ${c.overs} overs`).join(', ')}.`);
  else add('score', `${batting} are batting now and are ${inn.runs}/${inn.wickets} after ${oversText(inn.legalBalls)} overs in innings ${inn.innings}.`);
  add('result', m.resultText ? `Result: ${m.resultText}.` : 'The match is still being played, so there is no winner yet.');

  if (!state.done) {
    if (inn.target !== null) {
      const left = m.oversPerInnings * 6 - inn.legalBalls;
      const need = inn.target - inn.runs;
      add('chase', `${batting} need ${n(need, 'more run')} to win from ${n(left, 'ball')}. Target ${inn.target}, required run rate ${runRate(need, left)}.`);
    } else add('chase', `This is the first innings, so there is no target yet.`);
    add('runRate', `Current run rate of ${batting}: ${runRate(inn.runs, inn.legalBalls)}.`);
    const { over } = nextPosition(inn);
    add('crease', `Batting now: ${name(inn.strikerId)} on strike and ${name(inn.nonStrikerId)}. ${bowlerFor(state, over).name} bowls over ${over}.`);
  }
  const last = balls.at(-1);
  if (last) add('lastBall', `Last ball: ${name(last.bowlerId)} to ${name(last.batterId)}, ${outcome(last, name)}, in over ${last.over}.`);
  const lastOut = balls.filter((b) => b.wicketType).at(-1);
  add('lastWicket', lastOut
    ? `Last wicket to fall: ${outcome(lastOut, name).slice(5)}, in over ${lastOut.over} bowled by ${name(lastOut.bowlerId)}, at ${lastOut.totalRuns}/${lastOut.totalWickets} in innings ${lastOut.innings}.`
    : 'No wicket has fallen yet.');

  const all = cards.flatMap((c) => c.batting);
  const top = leaders(all, (b) => b.runs);
  add('topScorer', top.length ? `Top scorer of the match: ${list(top.map((b) => `${b.name} with ${n(b.runs, 'run')} off ${n(b.balls, 'ball')}`))}.` : 'Nobody has scored a run off the bat yet.');
  const bowl = leaders(cards.flatMap((c) => c.bowling), (b) => b.wickets);
  add('topBowler', bowl.length ? `Most wickets in the match: ${list(bowl.map((b) => `${b.name} with ${n(b.wickets, 'wicket')} for ${n(b.runs, 'run')}`))}.` : 'No bowler has taken a wicket yet.');
  for (const [key, word] of [['sixes', 'six'], ['fours', 'four']] as const) {
    const t = all.reduce((sum, b) => sum + b[key], 0);
    const l = leaders(all, (b) => b[key]);
    add(key, t ? `${n(t, word, key)} hit in the match. Most ${key}: ${list(l.map((b) => b.name))} with ${l[0][key]}.` : `No ${key} hit in the match yet.`);
  }
  // Rankings are worked out here so the AI never has to compare a list itself.
  const bowlers = cards.flatMap((c) => c.bowling);
  const costly = leaders(bowlers, (b) => b.runs);
  if (costly.length) add('other', `Most runs conceded by a bowler in the match (most expensive figures): ${list(costly.map((b) => `${b.name} with ${n(b.runs, 'run')} in ${b.overs} overs`))}.`);
  const settled = bowlers.filter((b) => b.legalBalls >= 6);
  if (settled.length) {
    const rates = settled.map((b) => b.economy);
    const at = (e: number) => list(settled.filter((b) => b.economy === e).map((b) => b.name));
    add('other', `Among bowlers with at least 1 over: best (lowest) economy ${Math.min(...rates)} by ${at(Math.min(...rates))}; worst (highest) economy ${Math.max(...rates)} by ${at(Math.max(...rates))}.`);
  }
  const quick = leaders(all.filter((b) => b.balls >= 10), (b) => b.strikeRate);
  if (quick.length) add('other', `Highest strike rate (fastest scorer) among batters who faced at least 10 balls: ${list(quick.map((b) => `${b.name} at ${b.strikeRate}`))}.`);
  const overs = cards.flatMap((c) => c.overRuns.filter((o) => o.complete).map((o) => ({ ...o, innings: c.innings })));
  if (overs.length) {
    const where = (runs: number) => list(overs.filter((o) => o.runs === runs).map((o) => `over ${o.over} of innings ${o.innings}`));
    const [low, high] = [Math.min(...overs.map((o) => o.runs)), Math.max(...overs.map((o) => o.runs))];
    add('other', `Among complete overs in the match: most runs ${high}, in ${where(high)}; fewest runs ${low}, in ${where(low)}.`);
  }
  for (const t of ['A', 'B'] as const) add('other', `${teamNames[t]} squad: ${list(state.squads[t].map((p) => p.name))}.`);
  return [...facts, ...cards.flatMap((c) => inningsFacts(c, m))];
}
