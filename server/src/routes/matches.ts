import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { BUCKETS } from '../cricket/predictions.js';
import { RateLimited, type ChatService } from '../fans/chat.js';
import type { PredictionService } from '../fans/predictions.js';
import { badRequest, notFound, parseBody } from '../lib/http.js';
import type { MatchService } from '../match/service.js';
import type { Simulator } from '../match/simulator.js';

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
});

interface MatchRouteDeps {
  matches: MatchService;
  simulators: Map<string, Simulator>;
  predictions: PredictionService;
  chat: ChatService;
}

export function matchRoutes({ matches, simulators, predictions, chat }: MatchRouteDeps): Router {
  const r = Router();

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
    const raw = req.query.since;
    const since = raw === undefined || raw === '' ? 0 : Number(raw);
    if (!Number.isInteger(since) || since < 0) throw badRequest('since must be a non-negative integer');
    res.json({ balls: await matches.ballsSince(id, since) });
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
    const { text } = parseBody(chatSchema, req.body);
    try {
      res.status(201).json({ message: await chat.post(id, req.user!, text) });
    } catch (err) {
      if (err instanceof RateLimited) res.set('Retry-After', String(err.retryAfterSeconds));
      throw err;
    }
  });

  r.get('/:id/chat', async (req, res) => {
    res.json({ messages: await chat.recent(known(String(req.params.id))) });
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
        sim.setInterval(body.intervalMs);
        break;
    }
    res.json({ simulator: sim.status(), match: matches.summary(id) });
  });

  return r;
}
