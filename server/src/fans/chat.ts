import type { AuthUser } from '../auth/tokens.js';
import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { HttpError, notFound } from '../lib/http.js';
import { RateLimit, type SharedStore } from '../lib/rate-limit.js';
import { listBans, refuseBanned, setBan } from './bans.js';
import type { Moderator } from './moderation.js';

export interface ChatMessage {
  type: 'chat';
  id: number;
  matchId: string;
  room: number;
  user: { id: string; name: string; admin?: true }; // admin is set by the server, so a name alone can't fake it
  text: string;
  createdAt: string;
}

/** Sent to fans when an admin hides one message, or bans a fan and so hides all of theirs. */
export interface ChatRemoved {
  type: 'chat_removed';
  matchId: string;
  id?: number;
  userId?: string;
}

export class RateLimited extends HttpError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', `You can send 5 messages every 10 seconds. Try again in ${retryAfterSeconds} s`);
  }
}

const HISTORY = 50;
const MESSAGES = `SELECT c.id, c.match_id, c.room, c.user_id, u.name, u.role, c.text, c.created_at
  FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.status = 'ok' AND u.banned_at IS NULL`;
type Row = { id: string; match_id: string; room: number; user_id: string; name: string; role: string; text: string; created_at: Date };

const author = (id: string, name: string, role: string): ChatMessage['user'] => ({ id, name, ...(role === 'admin' ? { admin: true as const } : {}) });

const toMessage = (r: Row): ChatMessage => ({
  type: 'chat', id: Number(r.id), matchId: r.match_id, room: r.room,
  user: author(r.user_id, r.name, r.role), text: r.text, createdAt: r.created_at.toISOString(),
});

export class ChatService {
  private limiter: RateLimit;

  constructor(
    private db: Db,
    private bus: Bus,
    private moderate: Moderator,
    store: SharedStore | null = null,
  ) {
    this.limiter = new RateLimit('chat', 5, 10_000, store);
  }

  async post(matchId: string, user: AuthUser, text: string, room = 1): Promise<ChatMessage> {
    // Before moderation, so blocked messages count too and nobody can hammer the filter.
    const wait = await this.limiter.hit(user.id);
    if (wait) throw new RateLimited(Math.ceil(wait / 1000));

    await refuseBanned(this.db, user.id);
    const verdict = await this.moderate(text);
    const { rows } = await this.db.query<{ id: string; created_at: Date }>(
      `INSERT INTO chat_messages (match_id, user_id, text, status, reason, room)
       SELECT $1, id, $3, $4, $5, $6 FROM users WHERE id = $2 AND banned_at IS NULL FOR SHARE
       RETURNING id, created_at`,
      [matchId, user.id, text, verdict.ok ? 'ok' : 'blocked', verdict.ok ? null : verdict.reason, room],
    );
    if (!rows.length) await refuseBanned(this.db, user.id); // banned while the message was being checked
    if (!verdict.ok) throw new HttpError(422, 'message_blocked', verdict.reason);

    const message: ChatMessage = {
      type: 'chat',
      id: Number(rows[0].id),
      matchId,
      room,
      user: author(user.id, user.name, user.role),
      text,
      createdAt: rows[0].created_at.toISOString(),
    };
    this.bus.share('chat', message);
    return message;
  }

  /** Takes a message out of the chat. It stays in the database, marked as blocked. */
  async hide(matchId: string, id: number): Promise<void> {
    const { rowCount } = await this.db.query(
      `UPDATE chat_messages SET status = 'blocked', reason = COALESCE(reason, 'Hidden by an admin') WHERE match_id = $1 AND id = $2`,
      [matchId, id],
    );
    if (!rowCount) throw notFound('No such message');
    this.bus.share('hidden', { matchId, id });
  }

  ban(matchId: string, userId: string, banned: boolean): Promise<void> {
    return setBan(this.db, this.bus, matchId, userId, banned);
  }

  bans(): Promise<{ userId: string; name: string }[]> {
    return listBans(this.db);
  }

  /** The latest messages in a room, oldest first. */
  async recent(matchId: string, room = 1): Promise<ChatMessage[]> {
    const { rows } = await this.db.query<Row>(
      `${MESSAGES} AND c.match_id = $1 AND c.room = $2 ORDER BY c.id DESC LIMIT ${HISTORY}`,
      [matchId, room],
    );
    return rows.reverse().map(toMessage);
  }

  /** Reads recent messages again, in case Redis did not bring some. The hub skips any it already sent. */
  async catchUp(seconds: number): Promise<void> {
    const { rows } = await this.db.query<Row>(
      `${MESSAGES} AND c.created_at > now() - make_interval(secs => $1) ORDER BY c.id DESC LIMIT 500`,
      [seconds],
    );
    for (const m of rows.reverse().map(toMessage)) this.bus.emit('chat', m);
  }
}
