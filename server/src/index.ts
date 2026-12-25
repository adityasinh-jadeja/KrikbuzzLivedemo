import http from 'node:http';
import { AskService } from './ai/ask.js';
import { Gemini } from './ai/client.js';
import { CommentaryService } from './ai/commentary.js';
import { SummaryService } from './ai/summary.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { DEMO_MATCH, seed } from './db/seed.js';
import { ChatService } from './fans/chat.js';
import { aiModerator, localModerator } from './fans/moderation.js';
import { PushService } from './fans/push.js';
import { PredictionService } from './fans/predictions.js';
import { Bus } from './lib/bus.js';
import { RedisRelay } from './lib/redis.js';
import { MatchService } from './match/service.js';
import { Simulator } from './match/simulator.js';
import { WsHub } from './ws/hub.js';

async function main() {
  const config = loadConfig();
  const db = createPool(config);

  const applied = await runMigrations(db, config.DB_SCHEMA);
  if (applied.length) console.log(`[db] applied migrations: ${applied.join(', ')}`);
  await seed(db, config);

  const bus = new Bus();
  const matches = new MatchService(db, bus, config.KEEP_CYCLES);
  await matches.load(DEMO_MATCH.id);

  const simulators = new Map<string, Simulator>();
  const sim = new Simulator(matches, DEMO_MATCH.id, config.SIM_INTERVAL_MS);
  simulators.set(DEMO_MATCH.id, sim);
  sim.onSpeed = (intervalMs) => bus.tell('speed', { matchId: DEMO_MATCH.id, intervalMs });
  bus.on('speed', ({ matchId, intervalMs }) => simulators.get(matchId)?.setInterval(intervalMs));

  // Servers on the same database schema show the same match, so they share a channel.
  const relay = config.REDIS_URL
    ? new RedisRelay(config.REDIS_URL, `krikbuzz:${config.DB_SCHEMA}`, bus, () => void catchUp())
    : null;

  const llm = config.GEMINI_API_KEY ? new Gemini(config.GEMINI_API_KEY) : null;
  console.log(llm ? '[ai] Gemini is on' : '[ai] no GEMINI_API_KEY: using scorecard lines and the word filter');
  const hub = new WsHub(matches, bus);
  const commentary = new CommentaryService(db, matches, bus, llm, (id) => hub.watching(id));
  const summaries = new SummaryService(db, matches, bus, llm, (id) => commentary.isWatched(id));
  const ai = { ask: new AskService(llm), commentary, summaries };

  const push = new PushService(db, bus, matches);
  const predictions = new PredictionService(db, matches, bus);
  const chat = new ChatService(db, bus, llm ? aiModerator(llm) : localModerator, relay);
  // Redis was away and is back: read whatever it could not deliver.
  let awaySince = Date.now();
  const catchUp = async () => {
    try {
      await matches.sync(DEMO_MATCH.id);
      await chat.catchUp((Date.now() - awaySince) / 1000 + 60); // a dead connection can go unnoticed for a while
      awaySince = Date.now();
    } catch (err) {
      console.error('[server] catch-up failed:', (err as Error).message);
    }
  };
  // While Redis is away, chat from other servers is read from the database every 2 seconds.
  const fallback = relay && setInterval(() => {
    if (relay.ready) awaySince = Date.now();
    else void catchUp();
  }, 2000);

  const app = createApp({ config, db, matches, simulators, predictions, chat, push, ai, store: relay });
  const server = http.createServer(app);
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(config.PORT, resolve));
  console.log(`[server] ${config.APP_ENV} listening on http://localhost:${config.PORT}`);

  if (config.SIM_ENABLED) {
    await sim.start();
    console.log(`[simulator] ${DEMO_MATCH.id}: one ball every ${config.SIM_INTERVAL_MS} ms`);
  }

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[server] ${signal}: shutting down`);
    await sim.halt().catch(() => {});
    await commentary.flush(false); // balls still waiting get their plain line
    if (fallback) clearInterval(fallback);
    await Promise.race([push.idle(), new Promise((r) => setTimeout(r, 3000))]);
    await relay?.close();
    hub.close(); // fans reconnect to the next instance with their last seq
    server.close();
    await db.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
