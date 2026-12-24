import { z } from 'zod';
import type { Db } from '../db/pool.js';
import { oversText, type BallRecord } from '../cricket/engine.js';
import { buildScorecard } from '../cricket/scorecard.js';
import type { Bus } from '../lib/bus.js';
import type { BallMessage, Commentary } from '../match/messages.js';
import type { MatchService } from '../match/service.js';
import { numbersIn, problemWith } from './check.js';
import type { Llm } from './client.js';
import { outcome, type MatchSnapshot } from './facts.js';

const MIN_GAP_MS = 8_000;
const MAX_BATCH = 12;
const BACKUP_MS = 20_000; // how long the server that bowled a ball has to describe it

const SYSTEM = `You are a lively cricket commentator. Write exactly one line, at most 20 words, for each ball.
Use only the facts given for that ball. You cannot see the match, so never mention the kind of shot or delivery, pace, direction, fielders, who took a catch, the crowd, the pitch or how anyone feels.
Say what happened on the ball first. Then add at most ONE other thing, and only if it is interesting (a wicket, a boundary, a milestone, a close chase). Most lines need no figures beyond the ball itself.
Every number must appear in that ball's facts, written in digits. Do no arithmetic. Name the batter or the bowler; a surname is enough. English only.
Sound like a person talking, not a scoresheet, and start each line differently. The style to aim for:
"Nothing doing there, Hegde wins that one." / "Just a single for Das." / "Six! Ghosh is in the mood now." / "Gone! Bowled him, and Rao has to go for 34." / "Too wide from Menon, a free run."`;
const SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: { type: 'object', properties: { seq: { type: 'integer' }, text: { type: 'string' } }, required: ['seq', 'text'] },
    },
  },
  required: ['lines'],
};
const reply = z.object({ lines: z.array(z.object({ seq: z.number(), text: z.string() })) });

// Details the ball data doesn't hold. A line that mentions one was made up.
const INVENTED = /\b(cover|covers|mid-?(on|off|wicket)|long-?(on|off)|point|gully|slips?|fine leg|square|third man|straight|drives?|drove|driven|pull(s|ed)?(?! (it|things) back)|cuts?|sweeps?|swept|flicks?|hooks?|loft(s|ed)?|edge[sd]?|yorker|bouncer|full toss|short ball|googly|spin(s|ner)?|swing(s|ing)?|seam(er)?|crowd|stadium|fielder|keeper|rope|stumps (shattered|flying)|middle stump|leg stump|off stump)\b/i;

export interface BallFacts { seq: number; text: string; ball: BallRecord }

/** What may be said about one ball, using only the match up to that ball. */
export function ballFacts(m: MatchSnapshot, seq: number): BallFacts | null {
  const upTo = m.balls.filter((b) => b.seq <= seq);
  const b = upTo.at(-1);
  if (!b || b.seq !== seq) return null;
  const name = (id: number) => m.players.get(id)?.name ?? `Player ${id}`;
  const card = buildScorecard(upTo.filter((x) => x.innings === b.innings), m.players)[0];
  const bat = card.batting.find((x) => x.playerId === b.batterId)!;
  const bowl = card.bowling.find((x) => x.playerId === b.bowlerId)!;
  const parts = [
    `${name(b.bowlerId)} to ${name(b.batterId)}: ${outcome(b, name)}.`,
    `${bat.name} has ${bat.runs} off ${bat.balls} balls.`,
    ...(bowl.wickets ? [`${bowl.name} has taken ${bowl.wickets} so far.`] : []),
    `${m.teamNames[card.battingTeam]} ${b.totalRuns}/${b.totalWickets} after ${oversText(b.legalBalls)} overs.`,
  ];
  if (b.target !== null) {
    const need = b.target - b.totalRuns;
    parts.push(need <= 0 ? 'They have reached the target and won.' : `They need ${need} more from ${m.oversPerInnings * 6 - b.legalBalls} balls.`);
  }
  return { seq, text: parts.join(' '), ball: b };
}

/** The line used when no AI line is available. */
export function plainLine(m: MatchSnapshot, f: BallFacts): string {
  const { ball: b } = f;
  const name = (id: number) => m.players.get(id)?.name ?? `Player ${id}`;
  const [batter, bowler] = [name(b.batterId), name(b.bowlerId)];
  const pick = (options: string[]) => options[f.seq % options.length];
  const total = b.runsBat + b.extrasRuns;
  const score = `${b.totalRuns}/${b.totalWickets}`;
  if (b.wicketType && b.dismissedId !== null) {
    const how = { bowled: 'is bowled', caught: 'is caught', lbw: 'is out lbw', runout: 'is run out', stumped: 'is stumped' }[b.wicketType];
    return `${name(b.dismissedId)} ${how}, and it is ${score}.`;
  }
  if (b.extrasType) {
    const kind = { wide: 'A wide', noball: 'A no-ball', bye: 'Byes', legbye: 'Leg byes' }[b.extrasType];
    return `${kind} off ${bowler}, ${total} to the total.`;
  }
  if (b.runsBat === 6) return pick([`Six! ${batter} takes ${bowler} all the way.`, `${batter} hits ${bowler} for six.`, `Maximum for ${batter}, and it is ${score}.`]);
  if (b.runsBat === 4) return pick([`Four more for ${batter}.`, `${batter} finds the boundary off ${bowler}.`, `Four! It is ${score} now.`]);
  if (b.runsBat === 0) return pick([`${bowler} keeps ${batter} quiet.`, `No run. ${batter} can’t get ${bowler} away.`, `A dot ball from ${bowler}.`]);
  return pick([`${batter} takes ${b.runsBat} off ${bowler}.`, `${b.runsBat} to ${batter}, and it is ${score}.`]);
}

/** Why an AI line can't be used, or null if it is fine. */
export function lineProblem(text: string, f: BallFacts, players: string[]): string | null {
  if (!text || text.length > 180) return 'length';
  if (INVENTED.test(text)) return 'it describes something the ball data does not hold';
  if (/\b(six|maximum)\b/i.test(text) && f.ball.runsBat !== 6) return 'not a six';
  if (/\bboundary\b/i.test(text) && f.ball.runsBat < 4) return 'not a boundary';
  if (numbersIn(text).length > 5) return 'too many numbers';
  return problemWith(text, [f.text], players);
}

/** Asks the AI for one line per ball and keeps only the lines that pass the check. */
export async function commentaryLines(llm: Llm, balls: BallFacts[], m: MatchSnapshot) {
  const good = new Map<number, string>();
  const rejected: { text: string; problem: string }[] = [];
  const { lines } = reply.parse(await llm.json({
    lane: 'commentary', system: SYSTEM, schema: SCHEMA, temperature: 0.9, timeoutMs: 12_000,
    prompt: balls.map((f) => `seq ${f.seq}: ${f.text}`).join('\n'),
  }));
  const players = [...m.players.values()].map((p) => p.name);
  for (const line of lines) {
    const facts = balls.find((f) => f.seq === line.seq);
    if (!facts) continue;
    const text = line.text.replace(/\s+/g, ' ').trim();
    const problem = lineProblem(text, facts, players);
    if (problem) rejected.push({ text, problem });
    else good.set(line.seq, text);
  }
  return { good, rejected };
}

const FRESH_MS = 15 * 60_000; // how long AI lines keep coming at full speed after someone arrives
const QUIET_GAP_MS = 5 * 60_000; // and how far apart they are once nobody new has come
const MAX_LINE_GAP_MS = 30_000;

/**
 * Decides when the AI may write commentary, so the free daily quota lasts. Someone who has just
 * arrived gets lines every few seconds. A page left open for hours gets one now and then, with
 * plain lines in between, and can't use up what the next visitor needs.
 */
export class AiPace {
  private requests = 0;
  private dayStarted: number | null = null;
  private lastAi = -Infinity;
  private lastArrival = -Infinity;

  constructor(private minGapMs: number) {}

  arrived(now: number): void {
    this.lastArrival = now;
  }

  private fresh(now: number): boolean {
    return now - this.lastArrival < FRESH_MS;
  }

  /** The gap also widens through the day, slowly at first. */
  private aiGap(now: number): number {
    return this.fresh(now) ? this.minGapMs * (1 + (this.requests / 120) ** 2) : Math.max(QUIET_GAP_MS, this.minGapMs);
  }

  due(now: number): boolean {
    return now - this.lastAi >= this.aiGap(now);
  }

  spend(now: number): void {
    if (this.dayStarted === null || now - this.dayStarted > 86_400_000) {
      this.dayStarted = now;
      this.requests = 0;
    }
    this.requests += 1;
    this.lastAi = now;
  }

  /** How long to collect balls before writing their lines, by AI or not. */
  lineGap(now: number): number {
    return this.fresh(now) ? Math.min(this.aiGap(now), MAX_LINE_GAP_MS) : this.minGapMs;
  }
}

/**
 * Writes one line for every ball, after the ball has already gone out to fans. It listens on
 * the bus and never holds up a delivery. Balls are grouped into one request every few seconds
 * to stay inside the free quota, and the AI is only called while someone is watching.
 * With several servers, the one that bowled a ball describes it; the others step in with a
 * plain line only if nothing arrives.
 */
export class CommentaryService {
  private waiting = new Map<string, BallFacts[]>();
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  private lastRun = 0;
  private pace: AiPace;
  private hadFans = false;
  private lastVisit = 0;
  private lastTold = 0;

  constructor(
    private db: Db,
    private matches: MatchService,
    private bus: Bus,
    private llm: Llm | null,
    private connected: (matchId: string) => number,
    minGapMs = MIN_GAP_MS,
    private backupMs = BACKUP_MS,
  ) {
    this.pace = new AiPace(minGapMs);
    bus.on('ball', (ball, own = true) => this.add(ball, own));
    bus.on('visit', () => this.arrive());
  }

  /** Someone used the match API, so treat the match as watched for the next minute. */
  visit(): void {
    this.arrive();
    if (this.lastVisit - this.lastTold < 20_000) return;
    this.lastTold = this.lastVisit;
    this.bus.tell('visit', {});
  }

  private arrive(): void {
    this.lastVisit = Date.now();
    this.pace.arrived(this.lastVisit);
  }

  isWatched(matchId: string): boolean {
    return this.connected(matchId) > 0 || Date.now() - this.lastVisit < 60_000;
  }

  private add(ball: BallMessage, own: boolean): void {
    if (ball.commentary) return; // another instance already wrote it
    const facts = ballFacts(this.matches.snapshot(ball.matchId), ball.seq);
    if (!facts) return;
    if (!own) {
      setTimeout(() => {
        if (ball.commentary) return; // the line arrived, as it almost always does
        this.write(ball.matchId, [facts], false).catch((err) => console.error('[commentary]', err.message));
      }, this.backupMs).unref();
      return;
    }
    const fans = this.connected(ball.matchId) > 0;
    if (fans && !this.hadFans) this.pace.arrived(Date.now()); // someone who only opened a WebSocket
    this.hadFans = fans;
    const list = this.waiting.get(ball.matchId) ?? [];
    this.waiting.set(ball.matchId, list);
    list.push(facts);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.busy) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(0, this.lastRun + this.pace.lineGap(Date.now()) - Date.now()));
    this.timer.unref();
  }

  /** Writes lines for everything waiting. Pass false to skip the AI, e.g. when shutting down. */
  async flush(useAi = true): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.busy = true;
    this.lastRun = Date.now();
    const work = [...this.waiting];
    this.waiting = new Map();
    try {
      for (const [matchId, balls] of work) await this.write(matchId, balls, useAi);
    } catch (err) {
      console.error('[commentary]', (err as Error).message);
    } finally {
      this.busy = false;
      if (this.waiting.size) this.schedule();
    }
  }

  private async write(matchId: string, balls: BallFacts[], useAi: boolean): Promise<void> {
    const m = this.matches.snapshot(matchId);
    const mayAsk = useAi && this.llm && this.isWatched(matchId) && this.pace.due(Date.now());
    const ai = mayAsk ? await this.fromAi(balls.slice(-MAX_BATCH), m) : new Map<number, string>();
    const lines = balls.map((f): Commentary & { seq: number } => {
      const text = ai.get(f.seq);
      return text ? { seq: f.seq, text, source: 'ai' } : { seq: f.seq, text: plainLine(m, f), source: 'template' };
    });
    // If another instance got there first, its line wins and everyone sees the same one.
    const { rows } = await this.db.query<{ seq: string; text: string; source: Commentary['source'] }>(
      `INSERT INTO commentary (match_id, seq, text, source)
       SELECT $1, v.seq, v.text, v.source FROM unnest($2::bigint[], $3::text[], $4::text[]) AS v(seq, text, source)
       JOIN balls b ON b.match_id = $1 AND b.seq = v.seq
       ON CONFLICT (match_id, seq) DO UPDATE SET text = commentary.text
       RETURNING seq, text, source`,
      [matchId, lines.map((l) => l.seq), lines.map((l) => l.text), lines.map((l) => l.source)],
    );
    const saved = rows.map((r) => ({ seq: Number(r.seq), text: r.text, source: r.source })).sort((a, b) => a.seq - b.seq);
    if (!saved.length) return;
    this.bus.share('commentary', { type: 'commentary', matchId, lines: saved });
  }

  private async fromAi(balls: BallFacts[], m: MatchSnapshot): Promise<Map<number, string>> {
    this.pace.spend(Date.now());
    try {
      return (await commentaryLines(this.llm!, balls, m)).good;
    } catch (err) {
      console.warn('[commentary] AI line unavailable:', (err as Error).message.slice(0, 120));
      return new Map();
    }
  }
}
