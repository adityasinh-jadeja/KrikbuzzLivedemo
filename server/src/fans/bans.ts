import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { badRequest, HttpError, notFound, unauthorized } from '../lib/http.js';

/** Read from the database each time, because a login token stays valid for days after a ban. */
export async function refuseBanned(db: Db, userId: string): Promise<void> {
  const { rows } = await db.query<{ banned: boolean }>('SELECT banned_at IS NOT NULL AS banned FROM users WHERE id = $1', [userId]);
  if (!rows.length) throw unauthorized('This account no longer exists');
  if (rows[0].banned) throw new HttpError(403, 'banned', 'This account has been banned from chat and predictions');
}

/** Bans a fan or lifts the ban. Nothing is deleted, so lifting it brings their messages and points back. */
export async function setBan(db: Db, bus: Bus, matchId: string, userId: string, banned: boolean): Promise<void> {
  const { rows } = await db.query<{ role: string }>('SELECT role FROM users WHERE id = $1', [userId]);
  if (!rows.length) throw notFound('No such user');
  if (rows[0].role === 'admin') throw badRequest('An admin can’t be banned');
  await db.query('UPDATE users SET banned_at = CASE WHEN $2 THEN COALESCE(banned_at, now()) END WHERE id = $1', [userId, banned]);
  bus.share('ban', { matchId, userId, banned });
}

export async function listBans(db: Db): Promise<{ userId: string; name: string }[]> {
  const { rows } = await db.query<{ userId: string; name: string }>(
    'SELECT id AS "userId", name FROM users WHERE banned_at IS NOT NULL ORDER BY banned_at DESC LIMIT 200',
  );
  return rows;
}
