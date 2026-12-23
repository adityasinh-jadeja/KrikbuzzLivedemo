import type { AuthUser } from '../auth/tokens.js';
import type { Db } from '../db/pool.js';
import type { Bus } from '../lib/bus.js';
import { HttpError } from '../lib/http.js';
import { SlidingWindow } from '../lib/rate-limit.js';
import type { Moderator } from './moderation.js';

export interface ChatMessage {
  type: 'chat';
  id: number;
  matchId: string;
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

export class ChatService {
  private limiter = new SlidingWindow(5, 10_000);

  constructor(
    private db: Db,
    private bus: Bus,
    private moderate: Moderator,
  ) {}

  async post(matchId: string, user: AuthUser, text: string): Promise<ChatMessage> {
    // Before moderation, so blocked messages count too and nobody can hammer the filter.
    const wait = this.limiter.hit(user.id);
    if (wait) throw new RateLimited(Math.ceil(wait / 1000));

    const verdict = await this.moderate(text);
    const { rows } = await this.db.query<{ id: string; created_at: Date }>(
      `INSERT INTO chat_messages (match_id, user_id, text, status, reason) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at`,
      [matchId, user.id, text, verdict.ok ? 'ok' : 'blocked', verdict.ok ? null : verdict.reason],
    );
    if (!verdict.ok) throw new HttpError(422, 'message_blocked', verdict.reason);

    const message: ChatMessage = {
      type: 'chat',
      id: Number(rows[0].id),
      matchId,
      user: { id: user.id, name: user.name },
      text,
      createdAt: rows[0].created_at.toISOString(),
    };
    this.bus.emit('chat', message);
    return message;
  }

  /** The latest messages, oldest first. */
  async recent(matchId: string): Promise<ChatMessage[]> {
    const { rows } = await this.db.query<{ id: string; user_id: string; name: string; text: string; created_at: Date }>(
      `SELECT c.id, c.user_id, u.name, c.text, c.created_at FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 AND c.status = 'ok' ORDER BY c.id DESC LIMIT ${HISTORY}`,
      [matchId],
    );
    return rows.reverse().map((r) => ({
      type: 'chat', id: Number(r.id), matchId, user: { id: r.user_id, name: r.name }, text: r.text, createdAt: r.created_at.toISOString(),
    }));
  }
}
