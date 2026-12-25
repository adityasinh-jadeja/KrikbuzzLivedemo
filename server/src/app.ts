import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Config } from './config.js';
import type { Db } from './db/pool.js';
import { optionalAuth } from './auth/middleware.js';
import type { SharedStore } from './lib/rate-limit.js';
import { securityHeaders } from './lib/headers.js';
import { errorHandler, notFoundHandler } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { matchRoutes, type AiServices } from './routes/matches.js';
import type { ChatService } from './fans/chat.js';
import type { PushService } from './fans/push.js';
import type { PredictionService } from './fans/predictions.js';
import type { MatchService } from './match/service.js';
import type { Simulator } from './match/simulator.js';

// client/dist sits at the repo root, two levels up from both src/ and dist/.
const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');

export interface AppDeps {
  config: Config;
  db: Db;
  matches: MatchService;
  simulators: Map<string, Simulator>;
  predictions: PredictionService;
  chat: ChatService;
  push: PushService;
  ai: AiServices;
  store?: SharedStore | null;
}

export function createApp({ config, db, ...fans }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render sits behind a proxy; needed for real client IPs
  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));
  app.use(optionalAuth(db, config.JWT_SECRET));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/api/push-key', async (_req, res) => {
    res.json({ publicKey: await fans.push.publicKey() });
  });
  app.use('/api/auth', authRoutes(db, config.JWT_SECRET, fans.store));
  app.use('/api/matches', matchRoutes(fans));

  app.use('/api', notFoundHandler);

  // Built files have a content hash in their name, so browsers may keep them; the page itself is always rechecked.
  app.use('/assets', express.static(path.join(CLIENT_DIR, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(CLIENT_DIR));
  app.use(errorHandler);
  return app;
}
