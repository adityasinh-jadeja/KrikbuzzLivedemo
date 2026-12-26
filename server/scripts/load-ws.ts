/**
 * Connects many fans, keeps dropping some mid-match, and checks that every fan ends up
 * with every ball exactly once, in order.
 *
 *   npm run load -- [http://localhost:8080] [fans=50] [seconds=30]
 */
import { WebSocket } from 'ws';

const base = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const FANS = Number(process.argv[3] ?? 50);
const SECONDS = Number(process.argv[4] ?? 30);
const MATCH = 'demo';
const REPLAY = 20; // every fan starts this many balls behind

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const balls = async (since: number): Promise<{ seq: number }[]> => {
  const res = await fetch(`${base}/api/matches/${MATCH}/balls?since=${since}`);
  if (!res.ok) throw new Error(`GET balls: ${res.status}`);
  return ((await res.json()) as { balls: { seq: number }[] }).balls;
};

const all = await balls(0);
const newest = all.at(-1)?.seq ?? 0;
const start = Math.max(0, newest - REPLAY);
const arrivals = new Map<number, number[]>(); // seq → when each live fan got it
const problems: string[] = [];
let running = true;
let drops = 0;
let reconnects = 0;

class Fan {
  last = start;
  ws!: WebSocket;
  caughtUpTo = Infinity;
  retry = 0;

  constructor(readonly id: number) {
    this.connect();
  }

  connect() {
    this.caughtUpTo = Infinity;
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=${MATCH}&since=${this.last}`);
    this.ws = ws;
    ws.on('message', (data) => {
      const now = performance.now();
      const msg = JSON.parse(data.toString()) as { type: string; seq: number; lastSeq: number };
      if (msg.type === 'welcome') {
        this.caughtUpTo = msg.lastSeq;
        this.retry = 0;
      }
      if (msg.type !== 'ball') return;
      if (msg.seq !== this.last + 1) problems.push(`fan ${this.id}: got ${msg.seq} after ${this.last}`);
      this.last = msg.seq;
      if (msg.seq > this.caughtUpTo) arrivals.set(msg.seq, [...(arrivals.get(msg.seq) ?? []), now]);
    });
    ws.on('error', () => {}); // 'close' follows and reconnects
    ws.on('close', () => {
      if (!running) return;
      reconnects++;
      const backoff = Math.min(5000, 250 * 2 ** this.retry++);
      setTimeout(() => running && this.connect(), backoff * (0.5 + Math.random()));
    });
  }
}

console.log(`${FANS} fans on ${base} for ${SECONDS}s, each starting ${newest - start} balls behind (seq ${start})`);
const fans = Array.from({ length: FANS }, (_, i) => new Fan(i + 1));
const end = Date.now() + SECONDS * 1000;
while (Date.now() < end) {
  await wait(1000);
  for (const fan of fans) {
    if (Math.random() < 0.05 && fan.ws.readyState === WebSocket.OPEN) {
      fan.ws.terminate(); // like losing signal: no goodbye
      drops++;
    }
  }
}

// Stop dropping, let everyone catch up, then compare with what the server stored.
const target = (await balls(start)).at(-1)?.seq ?? start;
const deadline = Date.now() + 10_000;
while (fans.some((f) => f.last < target) && Date.now() < deadline) await wait(100);
running = false;
for (const f of fans) f.ws.terminate();

const behind = fans.filter((f) => f.last < target);
for (const f of behind) problems.push(`fan ${f.id}: stopped at ${f.last}, expected ${target}`);
const spreads = [...arrivals.values()]
  .filter((t) => t.length > FANS / 2)
  .map((t) => Math.max(...t) - Math.min(...t))
  .sort((a, b) => a - b);

console.log(`balls: ${start + 1}..${target} | forced drops: ${drops} | reconnects: ${reconnects}`);
if (spreads.length) {
  console.log(`first fan to last fan, per ball: median ${spreads[spreads.length >> 1].toFixed(0)} ms, worst ${spreads.at(-1)!.toFixed(0)} ms`);
}
if (target <= newest) problems.push('no ball was bowled during the test: is the match paused?');
if (problems.length) {
  console.log(`FAILED (${problems.length} problems)`, problems.slice(0, 10));
  process.exitCode = 1;
} else {
  console.log(`PASSED: all ${FANS} fans got every ball once, in order`);
}
