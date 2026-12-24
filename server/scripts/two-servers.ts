/**
 * Runs two servers on one database and one Redis, to see them share a match:
 *
 *   npm run two      then open http://localhost:8080 and http://localhost:8081
 */
import { spawn } from 'node:child_process';
import { loadConfig } from '../src/config.js';

if (!loadConfig().REDIS_URL) {
  console.error('Set REDIS_URL in .env first.');
  process.exit(1);
}
const servers = [8080, 8081].map((port) => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { env: { ...process.env, PORT: String(port) } });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => process.stdout.write(String(d).replace(/^(?=.)/gm, `${port} `)));
  return child;
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => servers.forEach((s) => s.kill(signal)));
