import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Bus } from '../src/lib/bus.js';
import type { BallMessage } from '../src/match/messages.js';
import { WsHub } from '../src/ws/hub.js';

const ball = (seq: number) => ({ type: 'ball', matchId: 'demo', seq }) as BallMessage;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A stand-in match whose replay can be paused halfway, to hit the reconnect race on purpose. */
class FakeMatch {
  stored: BallMessage[] = [];
  gate: Promise<void> = Promise.resolve();
  fail = false;
  has(id: string) { return id === 'demo'; }
  isPaused() { return false; }
  lastSeq() { return this.stored.at(-1)?.seq ?? 0; }
  /** readLate: the read sees balls committed while it was in progress, as a database read can. */
  readLate = false;
  async ballsSince(_id: string, since: number) {
    const early = this.stored.filter((b) => b.seq > since);
    await this.gate;
    if (this.fail) throw new Error('db down');
    return this.readLate ? this.stored.filter((b) => b.seq > since) : early;
  }
}

let match: FakeMatch;
let bus: Bus;
let hub: WsHub;
let server: http.Server;
let base: string;

const bowl = (seq: number) => {
  match.stored.push(ball(seq));
  bus.emit('ball', ball(seq));
};

function fan(query: string) {
  const ws = new WebSocket(`${base}${query}`);
  const messages: { type: string; seq?: number; lastSeq?: number }[] = [];
  ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
  return {
    ws,
    messages,
    seqs: () => messages.filter((m) => m.type === 'ball').map((m) => m.seq),
    ready: () => expect.poll(() => messages[0]?.type).toBe('welcome'),
  };
}

const refusedWith = (path: string) =>
  new Promise<number | undefined>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('/ws', '')}${path}`);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('open', () => reject(new Error('connected')));
    ws.on('error', () => {});
  });

beforeEach(async () => {
  match = new FakeMatch();
  bus = new Bus();
  hub = new WsHub(match, bus);
  server = http.createServer();
  hub.attach(server);
  await new Promise<void>((r) => server.listen(0, r));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  for (let i = 1; i <= 10; i++) match.stored.push(ball(i));
});
afterEach(() => {
  hub.close();
  server.close();
});

describe('WebSocket hub', () => {
  it('replays only missed balls, in order, then goes live', async () => {
    const f = fan('?matchId=demo&since=7');
    await expect.poll(f.seqs).toEqual([8, 9, 10]);
    bowl(11);
    await expect.poll(f.seqs).toEqual([8, 9, 10, 11]);
  });

  it.each([false, true])('loses and repeats nothing when balls land mid-replay (read sees them: %s)', async (late) => {
    let open!: () => void;
    match.gate = new Promise((r) => { open = r; });
    match.readLate = late;
    const f = fan('?matchId=demo&since=8');
    await f.ready();
    bowl(11);
    bowl(12);
    await wait(50);
    expect(f.seqs()).toEqual([]); // held back: 11 must not overtake 9
    open();
    await expect.poll(() => f.seqs().length).toBe(4);
    bowl(13);
    await expect.poll(f.seqs).toEqual([9, 10, 11, 12, 13]);
  });

  it('starts from the next ball without since, and from the first with since=0', async () => {
    const fresh = fan('?matchId=demo');
    const all = fan('?matchId=demo&since=0');
    await Promise.all([fresh.ready(), all.ready()]);
    await expect.poll(() => all.seqs().length).toBe(10);
    bowl(11);
    await expect.poll(fresh.seqs).toEqual([11]);
    expect(fresh.messages[0].lastSeq).toBe(10);
  });

  it('still sends live balls to a fan whose since is ahead of the match', async () => {
    const f = fan('?matchId=demo&since=999');
    await f.ready();
    bowl(11);
    await expect.poll(f.seqs).toEqual([11]);
  });

  it('refuses bad requests before upgrading', async () => {
    expect(await refusedWith('/ws?matchId=nope')).toBe(404);
    expect(await refusedWith('/ws')).toBe(400);
    expect(await refusedWith('/ws?matchId=demo&since=-1')).toBe(400);
    expect(await refusedWith('/ws?matchId=demo&since=abc')).toBe(400);
    expect(await refusedWith('/other?matchId=demo')).toBe(404);
  });

  it('closes the fan so it retries when the replay fails', async () => {
    match.fail = true;
    const f = fan('?matchId=demo&since=5');
    const code = await new Promise((r) => f.ws.on('close', r));
    expect(code).toBe(1011);
    await expect.poll(() => hub.count('demo')).toBe(0);
  });

  it('tells fans when an admin pauses the match', async () => {
    const f = fan('?matchId=demo');
    await f.ready();
    expect(f.messages[0]).toMatchObject({ paused: false });
    bus.emit('status', { matchId: 'demo', paused: true });
    await expect.poll(() => f.messages.at(-1)).toMatchObject({ type: 'status', paused: true });
  });

  it('forgets fans who leave', async () => {
    const f = fan('?matchId=demo');
    await f.ready();
    expect(hub.count('demo')).toBe(1);
    f.ws.close();
    await expect.poll(() => hub.count('demo')).toBe(0);
  });

  describe('chat rooms', () => {
    const say = (id: number, room: number) =>
      bus.emit('chat', { type: 'chat', id, matchId: 'demo', room, user: { id: 'u', name: 'U' }, text: `m${id}`, createdAt: '' });
    const chat = (f: ReturnType<typeof fan>) => f.messages.filter((m) => m.type.startsWith('chat')) as unknown as { type: string; id?: number; messages?: { id: number }[] }[];
    const room = (f: ReturnType<typeof fan>) => (f.messages[0] as unknown as { room: number }).room;
    const enter = async (query = '') => { const f = fan(`?matchId=demo${query}`); await f.ready(); return f; };

    beforeEach(() => {
      hub.close();
      server.removeAllListeners('upgrade');
      hub = new WsHub(match, bus, undefined, 2); // rooms of two
      hub.attach(server);
    });

    it('fills rooms in order and keeps chat inside its room', async () => {
      const [a, b, c] = [await enter(), await enter(), await enter()];
      expect([a, b, c].map(room)).toEqual([1, 1, 2]);
      say(1, 1);
      say(2, 2);
      await expect.poll(() => chat(c).map((m) => m.id)).toEqual([2]);
      expect([a, b].map((f) => chat(f).map((m) => m.id))).toEqual([[1], [1]]);
      bowl(11); // balls still reach everyone
      await expect.poll(() => [a, b, c].map((f) => f.seqs())).toEqual([[11], [11], [11]]);
    });

    it('returns a fan to their room, or to an earlier one if theirs is empty', async () => {
      await enter();
      const [b, , d] = [await enter(), await enter(), await enter()];
      d.ws.close();
      b.ws.close();
      await expect.poll(() => hub.count('demo')).toBe(2);
      expect(room(await enter('&room=2'))).toBe(2);
      expect(room(await enter('&room=9'))).toBe(1);
    });

    it('counts fans on other servers', async () => {
      bus.receive('presence', { server: 'other', matchId: 'demo', rooms: { 1: 2, 2: 1 } });
      const f = await enter();
      expect(room(f)).toBe(2);
      expect(hub.watching('demo')).toBe(4);
    });

    it('sends a message once, even if it arrives twice', async () => {
      const f = await enter();
      say(1, 1);
      say(1, 1);
      say(2, 1);
      await expect.poll(() => chat(f).map((m) => m.id)).toEqual([1, 2]);
    });

    it('tells every fan about a removal, and never sends a message that was removed while waiting', async () => {
      const [a, , c] = [await enter(), await enter(), await enter()];
      for (const id of [1, 2, 3]) say(id, 1); // 1 goes at once, 2 and 3 wait
      bus.emit('hidden', { matchId: 'demo', id: 2 });
      bus.emit('ban', { matchId: 'demo', userId: 'someone', banned: false }); // lifting a ban removes nothing
      await expect.poll(() => chat(a).map((m) => [m.type, m.id])).toEqual([['chat', 1], ['chat_removed', 2], ['chat', 3]]);
      say(4, 1);
      bus.emit('ban', { matchId: 'demo', userId: 'u', banned: true });
      await new Promise((r) => setTimeout(r, 600));
      expect(chat(a).slice(3)).toEqual([{ type: 'chat_removed', matchId: 'demo', userId: 'u' }]);
      expect(chat(c).map((m) => m.type)).toEqual(['chat_removed', 'chat_removed']);
    });

    it('sends the first message at once and groups the rest', async () => {
      const f = await enter();
      for (let id = 1; id <= 50; id++) say(id, 1);
      await expect.poll(() => chat(f).length).toBe(2);
      expect(chat(f)[0].id).toBe(1);
      expect(chat(f)[1].messages!.map((m) => m.id)).toEqual(Array.from({ length: 49 }, (_, i) => i + 2));
    });
  });
});
