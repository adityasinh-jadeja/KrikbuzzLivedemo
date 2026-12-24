import { z } from 'zod';
import type { Db } from '../db/pool.js';
import { buildScorecard } from '../cricket/scorecard.js';
import type { Bus } from '../lib/bus.js';
import type { BallMessage } from '../match/messages.js';
import type { MatchService } from '../match/service.js';
import { problemWith } from './check.js';
import type { Llm } from './client.js';
import { buildFacts, inningsOver, type Fact, type FactKey } from './facts.js';

export interface InningsSummary {
  type: 'summary';
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  summary: string;
  highlights: string[]; // always 3
  source: 'ai' | 'template';
}

const CANDIDATES: FactKey[] = ['topScorer', 'topBowler', 'bestStand', 'bestOver', 'sixes', 'fours'];

const SYSTEM = `You write a short report on one innings of cricket, using only the numbered facts you are given.
- "summary": 2 sentences on how the innings went.
- "highlights": the 3 most interesting moments, each from a different fact, one sentence of at most 25 words. "fact" is the number of the fact it comes from; use only numbers and names found in that fact.
Copy numbers exactly, in digits. Do no arithmetic. Do not describe shots, the crowd or feelings, and do not guess what happens next. English only.`;
const SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    highlights: {
      type: 'array', minItems: 3, maxItems: 3,
      items: { type: 'object', properties: { fact: { type: 'integer' }, text: { type: 'string' } }, required: ['fact', 'text'] },
    },
  },
  required: ['summary', 'highlights'],
};
const reply = z.object({
  summary: z.string().trim().min(1).max(500),
  highlights: z.array(z.object({ fact: z.number().int(), text: z.string().trim().min(1).max(250) })).length(3),
});

// "Innings 1, Kolkata Comets batting: top scorer ..." reads better without its label.
const plain = (f: Fact) => {
  const t = f.text.replace(/^Innings \d, .+? batting: /, '');
  return t[0].toUpperCase() + t.slice(1);
};

const BACKUP_MS = 40_000; // longer than the AI may take, so only one server ever asks it

/** Writes and stores a summary with 3 highlights each time an innings ends. */
export class SummaryService {
  constructor(
    private db: Db,
    private matches: MatchService,
    private bus: Bus,
    private llm: Llm | null,
    private isWatched: (matchId: string) => boolean,
  ) {
    bus.on('ball', (ball, own = true) => {
      const job = this.inningsEnded(ball);
      if (!job) return;
      const run = () => void job(own).catch((err) => console.error('[summary]', err.message));
      // The server that bowled the last ball writes it. The others only fill in if it never did.
      if (own) run();
      else setTimeout(run, BACKUP_MS).unref();
    });
  }

  /** Reads the facts at once, because the next match starts within seconds of this one ending. */
  private inningsEnded(ball: BallMessage): ((useAi: boolean) => Promise<void>) | null {
    const m = this.matches.snapshot(ball.matchId);
    const balls = m.balls.filter((b) => b.seq <= ball.seq);
    const card = buildScorecard(balls, m.players).find((c) => c.innings === ball.innings);
    if (!card || !inningsOver(card, m)) return null;
    const all = buildFacts(m);
    const facts = all.filter((f) => f.innings === ball.innings && f.key !== 'other');
    const outcomeFact = all.find((f) => f.key === (ball.innings === 2 ? 'result' : 'chase'));
    if (outcomeFact && !/no winner yet|no target yet/.test(outcomeFact.text)) facts.push(outcomeFact);
    const players = [...m.players.values()].map((p) => p.name);
    return (useAi) => this.write(ball, facts, players, useAi);
  }

  private async write(ball: BallMessage, facts: Fact[], players: string[], useAi: boolean): Promise<void> {
    const text = (useAi && this.isWatched(ball.matchId) && await this.fromAi(facts, players)) || this.fallback(facts);
    const { rowCount } = await this.db.query(
      `INSERT INTO innings_summaries (match_id, cycle, innings, summary, highlights, source)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [ball.matchId, ball.cycle, ball.innings, text.summary, JSON.stringify(text.highlights), text.source],
    );
    if (rowCount) this.bus.share('summary', { type: 'summary', matchId: ball.matchId, cycle: ball.cycle, innings: ball.innings, ...text });
  }

  private async fromAi(facts: Fact[], players: string[]) {
    if (!this.llm) return null;
    try {
      const r = reply.parse(await this.llm.json({
        lane: 'summary', system: SYSTEM, schema: SCHEMA, temperature: 0.4, timeoutMs: 16_000,
        prompt: facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n'),
      }));
      const problem = problemWith(r.summary, facts.map((f) => f.text), players)
        ?? (new Set(r.highlights.map((h) => h.fact)).size < 3 ? 'repeated highlight' : null)
        ?? r.highlights.map((h) => (facts[h.fact - 1] ? problemWith(h.text, [facts[h.fact - 1].text], players) : 'unknown fact')).find(Boolean);
      if (problem) throw new Error(`rejected: ${problem}`);
      return { summary: r.summary, highlights: r.highlights.map((h) => h.text), source: 'ai' as const };
    } catch (err) {
      console.warn('[summary] using the scorecard instead:', (err as Error).message.slice(0, 120));
      return null;
    }
  }

  private fallback(facts: Fact[]) {
    const find = (k: FactKey) => facts.find((f) => f.key === k);
    const picks = CANDIDATES.flatMap((k) => find(k) ?? []).slice(0, 3).map(plain);
    const total = plain(find('total')!);
    const end = find('result') ?? find('chase');
    return { summary: end ? `${total} ${end.text}` : total, highlights: picks, source: 'template' as const };
  }

  /** The latest innings reports, newest first. */
  async recent(matchId: string): Promise<InningsSummary[]> {
    const { rows } = await this.db.query<Omit<InningsSummary, 'type' | 'matchId'>>(
      `SELECT cycle, innings, summary, highlights, source FROM innings_summaries
       WHERE match_id = $1 ORDER BY cycle DESC, innings DESC LIMIT 4`,
      [matchId],
    );
    return rows.map((r) => ({ type: 'summary', matchId, ...r }));
  }
}
