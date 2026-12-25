import type { Bucket, OverRef } from '../../server/src/cricket/predictions.js';
import type { ChatMessage, ChatRemoved } from '../../server/src/fans/chat.js';
import type { LeaderboardEntry, Prediction } from '../../server/src/fans/predictions.js';
import type { Answer } from '../../server/src/ai/ask.js';
import type { InningsSummary } from '../../server/src/ai/summary.js';
import type { BallMessage, Commentary } from '../../server/src/match/messages.js';

export type Ball = BallMessage;
export type CommentaryLine = Commentary & { seq: number };
export type { Answer, ChatMessage, InningsSummary, LeaderboardEntry, Prediction };
export type FanEvent = ChatMessage | ChatRemoved | { type: 'chats'; messages: ChatMessage[] } | InningsSummary | { type: 'leaderboard'; current: LeaderboardEntry[]; all: LeaderboardEntry[] };

export interface User { id: string; email: string; name: string; role: 'fan' | 'admin' }
export interface BannedFan { userId: string; name: string }
export interface Session { token: string; user: User }

export interface MatchDetail {
  id: string;
  teamA: string;
  teamB: string;
  status: 'scheduled' | 'live' | 'paused' | 'completed';
  cycle: number;
  oversPerInnings: number;
  lastSeq: number;
  cycleStartSeq: number;
  squads: Record<string, { id: number; name: string }[]>;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, options: { token?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.body === undefined ? 'GET' : 'POST',
      headers: {
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'Can’t reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, String(data?.details?.[0]?.message ?? data?.message ?? `The server answered ${res.status}. Try again.`));
  }
  return data as T;
}

export const api = {
  match: (id: string) => request<MatchDetail>(`/matches/${encodeURIComponent(id)}`),
  signup: (body: { email: string; password: string; name: string }) => request<Session>('/auth/signup', { body }),
  login: (body: { email: string; password: string }) => request<Session>('/auth/login', { body }),
  me: (token: string) => request<{ user: User }>('/auth/me', { token }),
  predict: (id: string, token: string, body: OverRef & { bucket: Bucket }) =>
    request<{ prediction: Prediction & { cycle: number } }>(`/matches/${encodeURIComponent(id)}/predictions`, { token, body }),
  myPredictions: (id: string, token: string) =>
    request<{ cycle: number; predictions: Prediction[] }>(`/matches/${encodeURIComponent(id)}/predictions`, { token }),
  leaderboard: (id: string, scope: 'all' | 'current') =>
    request<{ leaderboard: LeaderboardEntry[] }>(`/matches/${encodeURIComponent(id)}/leaderboard?scope=${scope}`),
  chat: (id: string, room: number) => request<{ messages: ChatMessage[] }>(`/matches/${encodeURIComponent(id)}/chat?room=${room}`),
  say: (id: string, token: string, text: string, room: number) =>
    request<{ message: ChatMessage }>(`/matches/${encodeURIComponent(id)}/chat`, { token, body: { text, room } }),
  hide: (id: string, token: string, messageId: number) =>
    request<{ hidden: number }>(`/matches/${encodeURIComponent(id)}/chat/${messageId}/hide`, { token, body: {} }),
  ban: (id: string, token: string, userId: string, banned: boolean) =>
    request<{ banned: boolean }>(`/matches/${encodeURIComponent(id)}/bans`, { token, body: { userId, banned } }),
  bans: (id: string, token: string) => request<{ bans: BannedFan[] }>(`/matches/${encodeURIComponent(id)}/bans`, { token }),
  ask: (id: string, token: string | null, question: string) =>
    request<Answer>(`/matches/${encodeURIComponent(id)}/ask`, { token: token ?? undefined, body: { question } }),
  commentary: (id: string, since: number) =>
    request<{ commentary: CommentaryLine[] }>(`/matches/${encodeURIComponent(id)}/commentary?since=${since}`),
  pushKey: () => request<{ publicKey: string }>('/push-key'),
  alertsOn: (id: string, device: PushSubscriptionJSON) =>
    request<{ cycle: number }>(`/matches/${encodeURIComponent(id)}/notifications`, { body: { endpoint: device.endpoint, keys: device.keys } }),
  alertsOff: (id: string, endpoint: string) =>
    request<{ stopped: boolean }>(`/matches/${encodeURIComponent(id)}/notifications/stop`, { body: { endpoint } }),
  summaries: (id: string) => request<{ summaries: InningsSummary[] }>(`/matches/${encodeURIComponent(id)}/summaries`),
  simulate: (id: string, token: string, body: { action: 'start' | 'stop' | 'reset' | 'speed'; intervalMs?: number }) =>
    request<{ simulator: { running: boolean; intervalMs: number } }>(`/matches/${encodeURIComponent(id)}/simulate`, { token, body }),
};
