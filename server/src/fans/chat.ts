import type { AuthUser } from '../auth/tokens.js';
import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { HttpError } from '../lib/http.js';
import { RateLimit, type SharedStore } from '../lib/rate-limit.js';
import type { Moderator } from './moderation.js';

export interface ChatMessage {
  type: 'chat';
  id: number;
  matchId: string;
  room: number;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

export class RateLimited extends HttpError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', `You can send 5 messages every 10 seconds. Try again in ${retryAfterSeconds} s`);
  }
}

const HISTORY = 50;
const MESSAGES = `SELECT c.id, c.match_id, c.room, c.user_id, u.name, c.text, c.created_at
  FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.status = 'ok'`;
type Row = { id: string; match_id: string; room: number; user_id: string; name: string; text: string; created_at: Date };

const toMessage = (r: Row): ChatMessage => ({
  type: 'chat', id: Number(r.id), matchId: r.match_id, room: r.room,
  user: { id: r.user_id, name: r.name }, text: r.text, createdAt: r.created_at.toISOString(),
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

    const verdict = await this.moderate(text);
    const { rows } = await this.db.query<{ id: string; created_at: Date }>(
      `INSERT INTO chat_messages (match_id, user_id, text, status, reason, room) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, created_at`,
      [matchId, user.id, text, verdict.ok ? 'ok' : 'blocked', verdict.ok ? null : verdict.reason, room],
    );
    if (!verdict.ok) throw new HttpError(422, 'message_blocked', verdict.reason);

    const message: ChatMessage = {
      type: 'chat',
      id: Number(rows[0].id),
      matchId,
      room,
      user: { id: user.id, name: user.name },
      text,
      createdAt: rows[0].created_at.toISOString(),
    };
    this.bus.share('chat', message);
    return message;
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
