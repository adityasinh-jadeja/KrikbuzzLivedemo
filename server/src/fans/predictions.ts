import { endsOver, type Bucket, type OverRef } from '../cricket/predictions.js';
import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { badRequest, conflict } from '../lib/http.js';
import type { MatchService } from '../match/service.js';
import { refuseBanned } from './bans.js';

export interface Prediction extends OverRef {
  bucket: Bucket;
  points: number | null; // null until the over is finished
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exact: number;
  predictions: number;
}
export type Scope = 'all' | 'current';

const TOP = 20;

export class PredictionService {
  private lastSent = new Map<string, string>();

  constructor(
    private db: Db,
    private matches: MatchService,
    private bus: Bus,
  ) {
    bus.on('ball', (b) => {
      const { runs, wickets, target } = b.score;
      if (endsOver({ ...b, totalRuns: runs, totalWickets: wickets, target })) void this.announce(b.matchId);
    });
    bus.on('ban', ({ matchId }) => void this.announce(matchId));
    bus.on('cycle', ({ matchId }) => void this.announce(matchId));
  }

  /**
   * Saves a prediction if the over has not started. The insert only goes through while the
   * match is still at the ball we checked against, and holds off the next ball until it is
   * saved, so a prediction can never slip in behind the first ball of its over.
   */
  async predict(matchId: string, userId: string, over: OverRef, bucket: Bucket): Promise<Prediction & { cycle: number }> {
    await refuseBanned(this.db, userId);
    for (let attempt = 0; attempt < 5; attempt++) {
      const pos = this.matches.position(matchId);
      if (over.over > pos.oversPerInnings) throw badRequest(`This match has ${pos.oversPerInnings} overs an innings`);
      if (!pos.isOpen(over)) throw conflict('over_locked', `Over ${over.over} has already started`);
      try {
        const { rowCount } = await this.db.query(
          `INSERT INTO predictions (match_id, cycle, user_id, innings, over, bucket)
           SELECT id, current_cycle, $2, $3, $4, $5 FROM matches
           WHERE id = $1 AND current_cycle = $6 AND last_seq = $7 FOR SHARE`,
          [matchId, userId, over.innings, over.over, bucket, pos.cycle, pos.lastSeq],
        );
        if (rowCount) return { ...over, bucket, points: null, cycle: pos.cycle };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw conflict('already_predicted', `You have already predicted over ${over.over}`);
        }
        throw err;
      }
      await this.matches.sync(matchId); // a ball landed meanwhile: look again
    }
    throw conflict('over_locked', 'The match moved on. Try the next over');
  }

  /** One fan's predictions for the match being played now. */
  async mine(matchId: string, userId: string): Promise<{ cycle: number; predictions: Prediction[] }> {
    const { cycle } = this.matches.position(matchId);
    const { rows } = await this.db.query<Prediction>(
      `SELECT innings, over, bucket, points FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND user_id = $3 ORDER BY innings, over`,
      [matchId, cycle, userId],
    );
    return { cycle, predictions: rows };
  }

  async leaderboard(matchId: string, scope: Scope): Promise<LeaderboardEntry[]> {
    const cycle = scope === 'current' ? this.matches.position(matchId).cycle : null;
    const { rows } = await this.db.query<LeaderboardEntry>(
      `SELECT rank() OVER (ORDER BY sum(p.points) DESC, count(*) FILTER (WHERE p.points = 10) DESC)::int AS rank,
              u.id AS "userId", u.name, sum(p.points)::int AS points,
              (count(*) FILTER (WHERE p.points = 10))::int AS exact, count(*)::int AS predictions
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND ($2::int IS NULL OR p.cycle = $2) AND p.points IS NOT NULL AND u.banned_at IS NULL
       GROUP BY u.id, u.name ORDER BY rank, u.name LIMIT ${TOP}`,
      [matchId, cycle],
    );
    return rows;
  }

  /** Sends the leaderboard to every fan after an over, if it changed. */
  private async announce(matchId: string): Promise<void> {
    try {
      const [current, all] = await Promise.all([this.leaderboard(matchId, 'current'), this.leaderboard(matchId, 'all')]);
      const key = JSON.stringify([current, all]);
      if (this.lastSent.get(matchId) === key) return;
      this.lastSent.set(matchId, key);
      this.bus.emit('leaderboard', { type: 'leaderboard', matchId, current, all });
    } catch (err) {
      console.error('[predictions] leaderboard failed:', (err as Error).message);
    }
  }
}
