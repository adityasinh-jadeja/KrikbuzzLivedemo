import {
  applyDelivery, newMatch, oversText, replayCycle, runRate,
  type BallRecord, type Delivery, type MatchState, type Player, type Squads, type Team,
} from '../cricket/engine.js';
import { bucketFor, BUCKETS, endsOver, isOpen, pointsFor, type OverRef } from '../cricket/predictions.js';
import { buildScorecard } from '../cricket/scorecard.js';
import type { Bus } from '../lib/bus.js';
import { notFound } from '../lib/http.js';
import { withTransaction, type Db } from '../db/pool.js';
import type { MatchSnapshot } from '../ai/facts.js';
import { rowCommentary, rowToRecord, toBallMessage, type BallMessage, type BallRow, type Commentary } from './messages.js';

const RING_SIZE = 2000; // recent balls kept in memory for fast reconnect replay
const BALLS = `SELECT b.*, c.text AS comment_text, c.source AS comment_source FROM balls b
  LEFT JOIN commentary c ON c.match_id = b.match_id AND c.seq = b.seq`;

type StoredBall = BallRecord & { seq: number; createdAt: Date };
export type MatchStatus = 'scheduled' | 'live' | 'paused' | 'completed';

/** The database moved on without this instance (another one wrote). Call sync() to catch up. */
export class StaleStateError extends Error {
  constructor(matchId: string) {
    super(`Match ${matchId} changed in the database`);
  }
}

interface LiveMatch {
  id: string;
  teamNames: { A: string; B: string };
  oversPerInnings: number;
  status: MatchStatus;
  lastSeq: number;
  players: Map<number, Player>;
  squads: Squads;
  state: MatchState;
  cycleBalls: StoredBall[]; // every ball of the current cycle
  recent: BallMessage[]; // ring buffer of the latest messages, ascending seq
}

export class MatchService {
  private matches = new Map<string, LiveMatch>();
  private writeChain = Promise.resolve(); // serialises ball writes

  constructor(
    private db: Db,
    private bus: Bus,
    private keepCycles: number,
  ) {
    // Redis only says that something changed. The balls themselves always come from the database, in order.
    bus.on('changed', ({ matchId }) => {
      if (this.has(matchId)) this.sync(matchId).catch((err) => console.error('[match] sync failed:', err.message));
    });
    bus.on('commentary', ({ matchId, lines }) => this.has(matchId) && this.addCommentary(matchId, lines));
  }

  /** Loads a match from the database and rebuilds its live state from the current cycle's balls. */
  async load(matchId: string): Promise<void> {
    const m = await this.db.query<{
      id: string; team_a: string; team_b: string; overs_per_innings: number;
      status: MatchStatus; current_cycle: number; last_seq: string; sim_paused: boolean;
    }>('SELECT * FROM matches WHERE id = $1', [matchId]);
    if (!m.rows[0]) throw new Error(`Match ${matchId} not found`);
    const row = m.rows[0];

    const pr = await this.db.query<{ id: number; team: Team; name: string; batting_order: number }>(
      'SELECT id, team, name, batting_order FROM players WHERE match_id = $1 ORDER BY team, batting_order',
      [matchId],
    );
    const players = new Map<number, Player>(
      pr.rows.map((p) => [p.id, { id: p.id, team: p.team, name: p.name, battingOrder: p.batting_order }]),
    );
    const squads: Squads = {
      A: pr.rows.filter((p) => p.team === 'A').map((p) => players.get(p.id)!),
      B: pr.rows.filter((p) => p.team === 'B').map((p) => players.get(p.id)!),
    };

    // Bounded by last_seq so a ball another instance writes meanwhile is left for sync().
    const br = await this.db.query<BallRow>(
      'SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND seq <= $3 ORDER BY seq',
      [matchId, row.current_cycle, row.last_seq],
    );
    const cycleBalls = br.rows.map(rowToRecord);
    const state = replayCycle(row.current_cycle, row.overs_per_innings, squads, cycleBalls);

    const teamNames = { A: row.team_a, B: row.team_b };
    const recentRows = await this.db.query<BallRow>(
      `SELECT * FROM (${BALLS} WHERE b.match_id = $1 AND b.seq <= $3 ORDER BY b.seq DESC LIMIT $2) t ORDER BY seq`,
      [matchId, RING_SIZE, row.last_seq],
    );
    const recent = recentRows.rows.map((r) => {
      const rec = rowToRecord(r);
      return toBallMessage(matchId, rec.seq, rec.createdAt, rec, players, teamNames, rowCommentary(r));
    });

    this.matches.set(matchId, {
      id: matchId,
      teamNames,
      oversPerInnings: row.overs_per_innings,
      status: row.sim_paused ? 'paused' : row.status === 'paused' ? 'live' : row.status,
      lastSeq: Number(row.last_seq),
      players,
      squads,
      state,
      cycleBalls,
      recent,
    });
  }

  has(matchId: string): boolean {
    return this.matches.has(matchId);
  }

  private get(matchId: string): LiveMatch {
    const m = this.matches.get(matchId);
    if (!m) throw notFound(`Match ${matchId} not found`);
    return m;
  }

  ids(): string[] {
    return [...this.matches.keys()];
  }

  /**
   * Stores one delivery. seq comes from bumping matches.last_seq in the same
   * transaction, so it is strictly increasing with no gaps or repeats.
   */
  recordDelivery(matchId: string, delivery: Delivery): Promise<BallMessage> {
    return this.serialise(() => this.write(matchId, delivery));
  }

  private serialise<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn);
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async write(matchId: string, delivery: Delivery): Promise<BallMessage> {
    const live = this.get(matchId);
    const { record, state } = applyDelivery(live.state, delivery);
    const { seq, createdAt } = await withTransaction(this.db, async (c) => {
      const u = await c.query<{ last_seq: string }>(
        // Only succeeds if nothing changed since this instance last looked, so two
        // instances can never both extend the same innings.
        `UPDATE matches SET last_seq = last_seq + 1
         WHERE id = $1 AND last_seq = $2 AND current_cycle = $3 AND NOT sim_paused RETURNING last_seq`,
        [matchId, live.lastSeq, live.state.cycle],
      );
      if (!u.rows[0]) throw new StaleStateError(matchId);
      const seq = Number(u.rows[0].last_seq);
      const r = record;
      const ins = await c.query<{ created_at: Date }>(
        `INSERT INTO balls (match_id, seq, cycle, innings, over, ball_in_over, batter_id, non_striker_id, bowler_id,
           runs_bat, extras_type, extras_runs, is_legal, wicket_type, dismissed_id, total_runs, total_wickets, legal_balls, target)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING created_at`,
        [matchId, seq, r.cycle, r.innings, r.over, r.ballInOver, r.batterId, r.nonStrikerId, r.bowlerId,
          r.runsBat, r.extrasType, r.extrasRuns, r.isLegal, r.wicketType, r.dismissedId,
          r.totalRuns, r.totalWickets, r.legalBalls, r.target],
      );
      if (endsOver(r)) {
        // Points land in the same transaction as the ball that decides them.
        const runs = [...live.cycleBalls, r]
          .filter((b) => b.innings === r.innings && b.over === r.over)
          .reduce((n, b) => n + b.runsBat + b.extrasRuns, 0);
        await c.query(
          `UPDATE predictions SET points = CASE WHEN bucket = $5 THEN 10 WHEN bucket = ANY($6::text[]) THEN 3 ELSE 0 END
           WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND points IS NULL`,
          [matchId, r.cycle, r.innings, r.over, bucketFor(runs), BUCKETS.filter((b) => pointsFor(b, runs) === 3)],
        );
      }
      return { seq, createdAt: ins.rows[0].created_at };
    });

    // Only after the commit does the ball become visible to anyone.
    live.state = state;
    live.lastSeq = seq;
    live.cycleBalls.push({ ...record, seq, createdAt });
    const msg = toBallMessage(matchId, seq, createdAt, record, live.players, live.teamNames);
    this.publish(live, msg, true);
    this.bus.tell('changed', { matchId });
    return msg;
  }

  private publish(live: LiveMatch, msg: BallMessage, own: boolean): void {
    live.recent.push(msg);
    if (live.recent.length > RING_SIZE) live.recent.splice(0, live.recent.length - RING_SIZE);
    this.bus.emit('ball', msg, own);
  }

  /** Copies in anything another instance wrote and publishes it here. Returns how many balls were new. */
  sync(matchId: string): Promise<number> {
    return this.serialise(async () => {
      const live = this.get(matchId);
      const m = await this.db.query<{ last_seq: string; current_cycle: number; sim_paused: boolean }>(
        'SELECT last_seq, current_cycle, sim_paused FROM matches WHERE id = $1',
        [matchId],
      );
      const row = m.rows[0];
      this.applyPaused(live, row.sim_paused);
      const { rows } = Number(row.last_seq) > live.lastSeq
        ? await this.db.query<BallRow>(
            `${BALLS} WHERE b.match_id = $1 AND b.seq > $2 ORDER BY b.seq`,
            [matchId, live.lastSeq],
          )
        : { rows: [] as BallRow[] };
      const records = rows.map(rowToRecord);

      const before = live.state.cycle;
      const cycle = Math.max(row.current_cycle, records.at(-1)?.cycle ?? 0);
      if (cycle !== before) live.cycleBalls = [];
      live.cycleBalls.push(...records.filter((b) => b.cycle === cycle));
      if (records.length || cycle !== before) {
        live.state = replayCycle(cycle, live.oversPerInnings, live.squads, live.cycleBalls);
      }
      for (const [i, rec] of records.entries()) {
        live.lastSeq = rec.seq;
        this.publish(live, toBallMessage(matchId, rec.seq, rec.createdAt, rec, live.players, live.teamNames, rowCommentary(rows[i])), false);
      }
      if (cycle !== before) this.bus.emit('cycle', { matchId, cycle });
      return records.length;
    });
  }

  isFinished(matchId: string): boolean {
    return this.get(matchId).state.done;
  }

  /** Starts the next cycle of a looping match, keeping seq increasing, and prunes old cycles. */
  startNextCycle(matchId: string): Promise<number> {
    return this.serialise(() => this.nextCycle(matchId));
  }

  private async nextCycle(matchId: string): Promise<number> {
    const live = this.get(matchId);
    const r = await this.db.query<{ current_cycle: number }>(
      `UPDATE matches SET current_cycle = current_cycle + 1
       WHERE id = $1 AND current_cycle = $2 AND last_seq = $3 RETURNING current_cycle`,
      [matchId, live.state.cycle, live.lastSeq],
    );
    if (!r.rows[0]) throw new StaleStateError(matchId);
    const cycle = r.rows[0].current_cycle;
    live.state = newMatch(cycle, live.oversPerInnings, live.squads);
    live.cycleBalls = [];
    this.bus.emit('cycle', { matchId, cycle });
    this.bus.tell('changed', { matchId });
    await this.prune(matchId, cycle).catch((err) => console.error('[match] prune failed:', err.message));
    return cycle;
  }

  private async prune(matchId: string, cycle: number): Promise<void> {
    const oldest = cycle - this.keepCycles + 1;
    if (oldest <= 1) return;
    await this.db.query('DELETE FROM balls WHERE match_id = $1 AND cycle < $2', [matchId, oldest]);
    await this.db.query('DELETE FROM innings_summaries WHERE match_id = $1 AND cycle < $2', [matchId, oldest]);
    await this.db.query(`DELETE FROM chat_messages WHERE match_id = $1 AND created_at < now() - interval '1 day'`, [matchId]);
  }

  /** Where the match stands, for deciding which overs can still be predicted. */
  position(matchId: string) {
    const { state, cycleBalls, lastSeq } = this.get(matchId);
    return {
      cycle: state.cycle,
      lastSeq,
      oversPerInnings: state.oversPerInnings,
      isOpen: (o: OverRef) => isOpen(state, cycleBalls.at(-1), o),
    };
  }

  isPaused(matchId: string): boolean {
    return this.get(matchId).status === 'paused';
  }

  async setPaused(matchId: string, paused: boolean): Promise<void> {
    const live = this.get(matchId);
    const status = paused ? 'paused' : 'live';
    await this.db.query('UPDATE matches SET sim_paused = $2, status = $3 WHERE id = $1', [matchId, paused, status]);
    this.applyPaused(live, paused);
    this.bus.tell('changed', { matchId });
  }

  private applyPaused(live: LiveMatch, paused: boolean): void {
    const changed = (live.status === 'paused') !== paused;
    live.status = paused ? 'paused' : 'live';
    if (changed) this.bus.emit('status', { matchId: live.id, paused });
  }

  lastSeq(matchId: string): number {
    return this.get(matchId).lastSeq;
  }

  /** Every stored ball with seq > since, ascending. Served from memory when the ring covers it. */
  async ballsSince(matchId: string, since: number): Promise<BallMessage[]> {
    const live = this.get(matchId);
    if (since >= live.lastSeq) return [];
    const first = live.recent[0];
    if (first && since >= first.seq - 1) return live.recent.filter((b) => b.seq > since);
    const { rows } = await this.db.query<BallRow>(
      `${BALLS} WHERE b.match_id = $1 AND b.seq > $2 ORDER BY b.seq`,
      [matchId, since],
    );
    return rows.map((row) => {
      const rec = rowToRecord(row);
      return toBallMessage(matchId, rec.seq, rec.createdAt, rec, live.players, live.teamNames, rowCommentary(row));
    });
  }

  /** The current match as the AI features read it. */
  snapshot(matchId: string): MatchSnapshot {
    const live = this.get(matchId);
    return {
      id: live.id,
      teamNames: live.teamNames,
      oversPerInnings: live.oversPerInnings,
      players: live.players,
      state: live.state,
      balls: [...live.cycleBalls],
      resultText: resultText(live),
    };
  }

  /** Attaches commentary to balls still in memory, so replays carry it. */
  private addCommentary(matchId: string, lines: (Commentary & { seq: number })[]): void {
    const { recent } = this.get(matchId);
    const first = recent[0]?.seq ?? 0;
    for (const { seq, text, source } of lines) {
      const ball = recent[seq - first]; // seq has no gaps
      if (ball?.seq === seq) ball.commentary = { text, source };
    }
  }

  summary(matchId: string) {
    const live = this.get(matchId);
    const inn = live.state.current;
    const lastBall = live.cycleBalls.at(-1);
    // Between innings the state has already moved on; show the finished innings until a ball is bowled.
    const showing = lastBall && lastBall.innings !== inn.innings
      ? { innings: lastBall.innings, team: live.players.get(lastBall.batterId)?.team ?? 'A', runs: lastBall.totalRuns, wickets: lastBall.totalWickets, legalBalls: lastBall.legalBalls, target: lastBall.target }
      : { innings: inn.innings, team: inn.battingTeam, runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legalBalls, target: inn.target };
    const result = live.state.result;
    return {
      id: live.id,
      teamA: live.teamNames.A,
      teamB: live.teamNames.B,
      status: live.status,
      cycle: live.state.cycle,
      oversPerInnings: live.oversPerInnings,
      lastSeq: live.lastSeq,
      score: {
        innings: showing.innings,
        battingTeam: live.teamNames[showing.team],
        runs: showing.runs,
        wickets: showing.wickets,
        overs: oversText(showing.legalBalls),
        runRate: runRate(showing.runs, showing.legalBalls),
        target: showing.target,
      },
      result: result
        ? {
            winner: result.winner ? live.teamNames[result.winner] : null,
            text: resultText(live)!,
          }
        : null,
    };
  }

  detail(matchId: string) {
    const live = this.get(matchId);
    const inn = live.state.current;
    const name = (id: number) => live.players.get(id)?.name ?? `Player ${id}`;
    const cards = buildScorecard(live.cycleBalls, live.players).map((c) => ({
      ...c,
      battingTeam: live.teamNames[c.battingTeam],
    }));
    return {
      ...this.summary(matchId),
      cycleStartSeq: live.cycleBalls[0]?.seq ?? live.lastSeq + 1, // first ball of the current match
      atCrease: live.state.done
        ? null
        : { striker: { id: inn.strikerId, name: name(inn.strikerId) }, nonStriker: { id: inn.nonStrikerId, name: name(inn.nonStrikerId) } },
      squads: {
        [live.teamNames.A]: live.squads.A.map((p) => ({ id: p.id, name: p.name })),
        [live.teamNames.B]: live.squads.B.map((p) => ({ id: p.id, name: p.name })),
      },
      scorecard: cards,
    };
  }
}

function resultText({ state, teamNames }: LiveMatch): string | null {
  const r = state.result;
  if (!r) return null;
  if (!r.winner) return 'Match tied';
  return `${teamNames[r.winner]} won by ${r.margin} ${r.by === 'runs' ? 'run' : 'wicket'}${r.margin === 1 ? '' : 's'}`;
}
