import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Bus } from '../lib/bus.js';
import type { BallMessage } from '../match/messages.js';

const HEARTBEAT_MS = 30_000;
const MAX_BUFFERED_BYTES = 1_000_000; // a fan this far behind is dropped and catches up by reconnecting

/** The part of MatchService the hub needs. */
export interface BallSource {
  has(matchId: string): boolean;
  lastSeq(matchId: string): number;
  isPaused(matchId: string): boolean;
  ballsSince(matchId: string, since: number): Promise<BallMessage[]>;
}

interface Fan {
  ws: WebSocket;
  cursor: number; // highest seq sent to this fan
  waiting: BallMessage[] | null; // live balls held back until the replay has been sent
  alive: boolean;
}

/**
 * WS /ws?matchId=<id>&since=<seq>
 *
 * Every fan gets each ball with seq > since exactly once, in order. The fan joins the live
 * room *before* missed balls are read, and live balls wait in a queue until the replay is
 * sent, so a ball bowled mid-reconnect is neither lost nor sent twice.
 */
export class WsHub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private rooms = new Map<string, Set<Fan>>();
  private heartbeat: NodeJS.Timeout;

  constructor(
    private balls: BallSource,
    bus: Bus,
    private maxBufferedBytes = MAX_BUFFERED_BYTES,
  ) {
    bus.on('ball', (ball) => this.broadcastBall(ball));
    bus.on('cycle', ({ matchId, cycle }) => this.broadcast(matchId, { type: 'cycle', matchId, cycle }));
    bus.on('status', ({ matchId, paused }) => this.broadcast(matchId, { type: 'status', matchId, paused }));
    bus.on('leaderboard', (m) => this.broadcast(m.matchId, m));
    bus.on('chat', (m) => this.broadcast(m.matchId, m));
    bus.on('commentary', (m) => this.broadcast(m.matchId, m));
    bus.on('summary', (m) => this.broadcast(m.matchId, m));
    this.heartbeat = setInterval(() => this.checkAlive(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
  }

  /** Fans currently connected to a match. */
  count(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) for (const fan of room) fan.ws.close(1001, 'server restarting');
    this.wss.close();
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return reject(socket, 400, 'Bad Request');
    }
    if (url.pathname !== '/ws') return reject(socket, 404, 'Not Found');
    const matchId = url.searchParams.get('matchId') ?? '';
    if (!matchId) return reject(socket, 400, 'Bad Request');
    if (!this.balls.has(matchId)) return reject(socket, 404, 'Not Found');
    // Without since, a fan starts from the next live ball.
    const raw = url.searchParams.get('since');
    const since = raw ? Number(raw) : null;
    if (since !== null && (!Number.isSafeInteger(since) || since < 0)) return reject(socket, 400, 'Bad Request');

    this.wss.handleUpgrade(req, socket, head, (ws) => void this.join(ws, matchId, since));
  }

  private async join(ws: WebSocket, matchId: string, since: number | null): Promise<void> {
    const lastSeq = this.balls.lastSeq(matchId);
    const fan: Fan = { ws, cursor: Math.min(since ?? lastSeq, lastSeq), waiting: [], alive: true };
    const room = this.rooms.get(matchId) ?? new Set<Fan>();
    this.rooms.set(matchId, room);
    room.add(fan); // subscribe first, then read what was missed
    ws.on('close', () => room.delete(fan));
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => { fan.alive = true; });

    ws.send(JSON.stringify({ type: 'welcome', matchId, lastSeq, paused: this.balls.isPaused(matchId) }));
    try {
      for (const ball of await this.balls.ballsSince(matchId, fan.cursor)) deliver(fan, ball);
      for (const ball of fan.waiting ?? []) deliver(fan, ball);
      fan.waiting = null; // live from here on
    } catch (err) {
      console.error('[ws] replay failed:', (err as Error).message);
      ws.close(1011, 'replay failed'); // the fan retries with the same since
    }
  }

  private broadcastBall(ball: BallMessage): void {
    const room = this.rooms.get(ball.matchId);
    if (!room?.size) return;
    const text = JSON.stringify(ball); // serialised once, however many fans
    for (const fan of room) {
      if (fan.waiting) fan.waiting.push(ball);
      else if (fan.ws.bufferedAmount > this.maxBufferedBytes) fan.ws.terminate();
      else deliver(fan, ball, text);
    }
  }

  private broadcast(matchId: string, message: object): void {
    const text = JSON.stringify(message);
    for (const { ws } of this.rooms.get(matchId) ?? []) {
      if (ws.bufferedAmount > this.maxBufferedBytes) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.send(text);
    }
  }

  private checkAlive(): void {
    for (const room of this.rooms.values()) {
      for (const fan of room) {
        if (!fan.alive) fan.ws.terminate();
        else {
          fan.alive = false;
          fan.ws.ping();
        }
      }
    }
  }
}

function deliver(fan: Fan, ball: BallMessage, text?: string): void {
  if (ball.seq <= fan.cursor || fan.ws.readyState !== WebSocket.OPEN) return;
  fan.ws.send(text ?? JSON.stringify(ball));
  fan.cursor = ball.seq;
}

function reject(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
