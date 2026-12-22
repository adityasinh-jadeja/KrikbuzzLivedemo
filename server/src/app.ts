import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Config } from './config.js';
import type { Db } from './db/pool.js';
import { optionalAuth } from './auth/middleware.js';
import { errorHandler, notFoundHandler } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { matchRoutes } from './routes/matches.js';
import type { MatchService } from './match/service.js';
import type { Simulator } from './match/simulator.js';

// client/dist sits at the repo root, two levels up from both src/ and dist/.
const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');

export interface AppDeps {
  config: Config;
  db: Db;
  matches: MatchService;
  simulators: Map<string, Simulator>;
}

export function createApp({ config, db, matches, simulators }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render sits behind a proxy; needed for real client IPs
  app.use(express.json({ limit: '16kb' }));
  app.use(optionalAuth(config.JWT_SECRET));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/api/auth', authRoutes(db, config.JWT_SECRET));
  app.use('/api/matches', matchRoutes(matches, simulators));

  app.use('/api', notFoundHandler);

  // Built files have a content hash in their name, so browsers may keep them; the page itself is always rechecked.
  app.use('/assets', express.static(path.join(CLIENT_DIR, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(CLIENT_DIR));
  app.use(errorHandler);
  return app;
}
