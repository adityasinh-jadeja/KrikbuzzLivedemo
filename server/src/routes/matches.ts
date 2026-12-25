import { Router } from 'express';
import { z } from 'zod';
import type { AskService } from '../ai/ask.js';
import type { CommentaryService } from '../ai/commentary.js';
import type { SummaryService } from '../ai/summary.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { BUCKETS } from '../cricket/predictions.js';
import { RateLimited, type ChatService } from '../fans/chat.js';
import { isPushService, type PushService } from '../fans/push.js';
import type { PredictionService } from '../fans/predictions.js';
import { badRequest, notFound, parseBody, refuseIfLimited } from '../lib/http.js';
import { RateLimit, type SharedStore } from '../lib/rate-limit.js';
import { visitorKey } from '../lib/visitor.js';
import type { MatchService } from '../match/service.js';
import type { Simulator } from '../match/simulator.js';

const MAX_ROOM = 100_000;

const simulateSchema = z.object({
  action: z.enum(['start', 'stop', 'reset', 'speed']),
  intervalMs: z.number().int().min(200).max(3000).optional(),
});

const predictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)], 'innings must be 1 or 2'),
  over: z.number().int().min(1),
  bucket: z.enum(BUCKETS),
});

const chatSchema = z.object({
  text: z
    .string()
    .max(2000)
    .transform((t) => t.replace(/[\p{Cc}\p{Cf}]+/gu, (c) => (/\s/.test(c) ? ' ' : c === '\u200d' ? c : '')).replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, 'Write a message first').max(300, 'Keep messages under 300 characters')),
  room: z.number().int().min(1).max(MAX_ROOM).default(1),
});

const banSchema = z.object({ userId: z.guid('userId must be an id'), banned: z.boolean() });

const endpoint = z.string().max(1000).refine(isPushService, 'endpoint must be a browser push service');
const deviceSchema = z.object({
  endpoint,
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}=?$/), auth: z.string().regex(/^[\w-]{22}(==)?$/) }),
});

const askSchema = z.object({
  question: z.string().trim().min(1, 'Ask a question first').max(300, 'Keep questions under 300 characters'),
});

export interface AiServices {
  ask: AskService;
  commentary: CommentaryService;
  summaries: SummaryService;
}

interface MatchRouteDeps {
  matches: MatchService;
  simulators: Map<string, Simulator>;
  predictions: PredictionService;
  chat: ChatService;
  push: PushService;
  ai: AiServices;
  store?: SharedStore | null;
}

function sinceParam(raw: unknown): number {
  const since = raw === undefined || raw === '' ? 0 : Number(raw);
  if (!Number.isInteger(since) || since < 0) throw badRequest('since must be a non-negative integer');
  return since;
}

function roomParam(raw: unknown): number {
  const room = raw === undefined || raw === '' ? 1 : Number(raw);
  if (!Number.isInteger(room) || room < 1 || room > MAX_ROOM) throw badRequest('room must be a positive integer');
  return room;
}

export function matchRoutes({ matches, simulators, predictions, chat, push, ai, store }: MatchRouteDeps): Router {
  const r = Router();
  const alertLimit = new RateLimit('alerts', 30, 60_000, store);
  const askLimit = new RateLimit('ask', 10, 60_000, store);

  r.use((_req, _res, next) => {
    ai.commentary.visit();
    next();
  });

  const known = (id: string) => {
    if (!matches.has(id)) throw notFound(`Match ${id} not found`);
    return id;
  };

  r.get('/', (_req, res) => {
    res.json({ matches: matches.ids().map((id) => matches.summary(id)) });
  });

  r.get('/:id', (req, res) => {
    res.json(matches.detail(known(String(req.params.id))));
  });

  r.get('/:id/balls', async (req, res) => {
    const id = known(String(req.params.id));
    res.json({ balls: await matches.ballsSince(id, sinceParam(req.query.since)) });
  });

  r.post('/:id/predictions', requireAuth, async (req, res) => {
    const id = known(String(req.params.id));
    const { innings, over, bucket } = parseBody(predictionSchema, req.body);
    res.status(201).json({ prediction: await predictions.predict(id, req.user!.id, { innings, over }, bucket) });
  });

  r.get('/:id/predictions', requireAuth, async (req, res) => {
    res.json(await predictions.mine(known(String(req.params.id)), req.user!.id));
  });

  // Every demo match by default; ?scope=current for the one being played now.
  r.get('/:id/leaderboard', async (req, res) => {
    const scope = req.query.scope === 'current' ? 'current' : 'all';
    res.json({ scope, leaderboard: await predictions.leaderboard(known(String(req.params.id)), scope) });
  });

  r.post('/:id/chat', requireAuth, async (req, res) => {
    const id = known(String(req.params.id));
    const { text, room } = parseBody(chatSchema, req.body);
    try {
      res.status(201).json({ message: await chat.post(id, req.user!, text, room) });
    } catch (err) {
      if (err instanceof RateLimited) res.set('Retry-After', String(err.retryAfterSeconds));
      throw err;
    }
  });

  r.get('/:id/chat', async (req, res) => {
    res.json({ messages: await chat.recent(known(String(req.params.id)), roomParam(req.query.room)) });
  });

  r.post('/:id/chat/:messageId/hide', requireRole('admin'), async (req, res) => {
    const id = known(String(req.params.id));
    const messageId = Number(req.params.messageId);
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw badRequest('messageId must be a positive integer');
    await chat.hide(id, messageId);
    res.json({ hidden: messageId });
  });

  r.post('/:id/bans', requireRole('admin'), async (req, res) => {
    const id = known(String(req.params.id));
    const { userId, banned } = parseBody(banSchema, req.body);
    await chat.ban(id, userId, banned);
    res.json({ userId, banned });
  });

  r.get('/:id/bans', requireRole('admin'), async (req, res) => {
    known(String(req.params.id));
    res.json({ bans: await chat.bans() });
  });

  // Wicket alerts for the match being played now. No login: the browser's own address is all we need.
  r.post('/:id/notifications', async (req, res) => {
    const id = known(String(req.params.id));
    const device = parseBody(deviceSchema, req.body);
    refuseIfLimited(res, await alertLimit.hit(visitorKey(req)), 'Too many changes to wicket alerts');
    res.status(201).json({ cycle: await push.add(id, device) });
  });

  r.post('/:id/notifications/stop', async (req, res) => {
    known(String(req.params.id));
    await push.remove(parseBody(z.object({ endpoint }), req.body).endpoint);
    res.json({ stopped: true });
  });

  // No login needed, so fans can ask before they sign up. Limited per account, or per address without one.
  r.post('/:id/ask', async (req, res) => {
    const id = known(String(req.params.id));
    const { question } = parseBody(askSchema, req.body);
    refuseIfLimited(res, await askLimit.hit(req.user?.id ?? visitorKey(req)), 'You can ask 10 questions a minute');
    res.json(await ai.ask.ask(question, matches.snapshot(id)));
  });

  // Lines for balls after since, for a fan who reconnects and missed them.
  r.get('/:id/commentary', async (req, res) => {
    const id = known(String(req.params.id));
    const balls = await matches.ballsSince(id, sinceParam(req.query.since));
    res.json({ commentary: balls.flatMap((b) => (b.commentary ? { seq: b.seq, ...b.commentary } : [])) });
  });

  r.get('/:id/summaries', async (req, res) => {
    res.json({ summaries: await ai.summaries.recent(known(String(req.params.id))) });
  });

  r.post('/:id/simulate', requireRole('admin'), async (req, res) => {
    const id = known(String(req.params.id));
    const sim = simulators.get(id);
    if (!sim) throw badRequest(`Match ${id} has no simulator on this server`);
    const body = parseBody(simulateSchema, req.body);
    switch (body.action) {
      case 'start': await sim.start(); break;
      case 'stop': await sim.stop(); break;
      case 'reset': await sim.reset(); break;
      case 'speed':
        if (body.intervalMs === undefined) throw badRequest('intervalMs is required for speed');
        sim.changeSpeed(body.intervalMs);
        break;
    }
    res.json({ simulator: sim.status(), match: matches.summary(id) });
  });

  return r;
}
