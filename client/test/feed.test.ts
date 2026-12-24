import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveFeed } from '../src/feed.js';

class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  close() {}
  say(msg: object) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}
const socket = () => FakeSocket.all.at(-1)!;
const ball = (seq: number, cycle = 1) => ({ type: 'ball', seq, cycle });

let seqs: number[];
let batches: number;
let states: string[];
let resets: number;
let feed: LiveFeed;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
  seqs = []; states = []; batches = 0; resets = 0;
  feed = new LiveFeed({
    matchId: 'demo', since: 5, url: 'ws://x',
    onBalls: (b) => { batches++; seqs.push(...b.map((x) => x.seq)); },
    onConnection: (s) => states.push(s),
    onPaused: () => {},
    onReset: () => { resets++; },
  });
});
afterEach(() => { feed.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('reconnects from the last ball seen and skips repeats', () => {
  expect(socket().url).toBe('ws://x/ws?matchId=demo&since=5&room=1');
  socket().say({ type: 'welcome', lastSeq: 7 });
  [6, 7, 7].forEach((n) => socket().say(ball(n)));
  vi.advanceTimersByTime(50);
  expect(seqs).toEqual([6, 7]);
  expect(batches).toBe(1);
  socket().onclose?.();
  vi.advanceTimersByTime(600);
  expect(socket().url).toContain('since=7');
  expect(states).toEqual(['connecting', 'live', 'reconnecting', 'reconnecting']);
});

it('asks again instead of showing a gap', () => {
  socket().say(ball(6));
  socket().say(ball(8));
  vi.advanceTimersByTime(600);
  expect(seqs).toEqual([6]);
  expect(FakeSocket.all).toHaveLength(2);
  expect(socket().url).toContain('since=6');
});

it('accepts a jump into a newer match', () => {
  socket().say(ball(6, 1));
  socket().say(ball(900, 4));
  vi.advanceTimersByTime(50);
  expect(seqs).toEqual([6, 900]);
});

it('replaces a connection that goes silent', () => {
  socket().say({ type: 'welcome', lastSeq: 5 });
  vi.advanceTimersByTime(21_000);
  expect(FakeSocket.all).toHaveLength(2);
});

it('starts over when the server no longer has our history', () => {
  socket().say({ type: 'welcome', lastSeq: 2 });
  expect(resets).toBe(1);
  vi.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});
