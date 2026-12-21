import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { badRequest, notFound, parseBody } from '../lib/http.js';
import type { MatchService } from '../match/service.js';
import type { Simulator } from '../match/simulator.js';

const simulateSchema = z.object({
  action: z.enum(['start', 'stop', 'reset', 'speed']),
  intervalMs: z.number().int().min(200).max(3000).optional(),
});

export function matchRoutes(matches: MatchService, simulators: Map<string, Simulator>): Router {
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
