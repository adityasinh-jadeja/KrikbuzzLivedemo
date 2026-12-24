import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import type { ChatMessage, ChatRemoved } from '../fans/chat.js';
import type { Bus } from '../lib/bus.js';
import type { BallMessage } from '../match/messages.js';

const HEARTBEAT_MS = 30_000;
const MAX_BUFFERED_BYTES = 1_000_000; // a fan this far behind is dropped and catches up by reconnecting

const CHAT_ROOM_SIZE = 500;
const CHAT_GAP_MS = 250; // a fan gets at most one chat send in this time
const PRESENCE_MS = 10_000;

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

interface ChatRoom {
  fans: Set<Fan>;
  waiting: ChatMessage[];
  timer: NodeJS.Timeout | null;
}

/**
 * WS /ws?matchId=<id>&since=<seq>
 *
 * Every fan gets each ball with seq > since exactly once, in order. The fan joins the live
 * room *before* missed balls are read, and live balls wait in a queue until the replay is
 * sent, so a ball bowled mid-reconnect is neither lost nor sent twice.
 *
 * Balls go to everyone. Chat goes only to the sender's room of about 500 fans, in groups:
 * with everyone in one room, 100,000 fans would turn 100 messages into 10 million sends.
 */
export class WsHub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private rooms = new Map<string, Set<Fan>>();
  private chat = new Map<string, Map<number, ChatRoom>>();
  private id = randomUUID();
  private sentChat = new Set<number>(); // recent message ids, because one may arrive by Redis and from the database
  private told = new Map<string, number>(); // fan count last sent to the other servers
  private others = new Map<string, { rooms: Record<string, number>; at: number }>(); // fans on other servers
  private heartbeat: NodeJS.Timeout;
  private presence: NodeJS.Timeout;

  constructor(
    private balls: BallSource,
    private bus: Bus,
    private maxBufferedBytes = MAX_BUFFERED_BYTES,
    private chatRoomSize = CHAT_ROOM_SIZE,
  ) {
    bus.on('ball', (ball) => this.broadcastBall(ball));
    bus.on('cycle', ({ matchId, cycle }) => this.broadcast(matchId, { type: 'cycle', matchId, cycle }));
    bus.on('status', ({ matchId, paused }) => this.broadcast(matchId, { type: 'status', matchId, paused }));
    bus.on('leaderboard', (m) => this.broadcast(m.matchId, m));
    bus.on('chat', (m) => this.sendChat(m));
    bus.on('hidden', ({ matchId, id }) => this.removeChat({ type: 'chat_removed', matchId, id }));
    bus.on('ban', ({ matchId, userId, banned }) => { if (banned) this.removeChat({ type: 'chat_removed', matchId, userId }); });
    bus.on('presence', ({ server, matchId, rooms }) => this.others.set(`${matchId} ${server}`, { rooms, at: Date.now() }));
    bus.on('commentary', (m) => this.broadcast(m.matchId, m));
    bus.on('summary', (m) => this.broadcast(m.matchId, m));
    this.heartbeat = setInterval(() => this.checkAlive(), HEARTBEAT_MS);
    this.heartbeat.unref();
    this.presence = setInterval(() => { for (const id of this.rooms.keys()) this.announce(id); }, PRESENCE_MS);
    this.presence.unref();
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
  }

  /** Fans of a match on every server, as far as this one knows. */
  watching(matchId: string): number {
    return this.count(matchId) + this.elsewhere(matchId).reduce((n, r) => n + Object.values(r).reduce((a, b) => a + b, 0), 0);
  }

  /** Fans of a match on this server. */
  count(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  close(): void {
    clearInterval(this.heartbeat);
    clearInterval(this.presence);
    for (const rooms of this.chat.values()) for (const room of rooms.values()) if (room.timer) clearTimeout(room.timer);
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

    // A reconnecting fan asks for the chat room they were in.
    const wanted = Number(url.searchParams.get('room')) || 1;
    this.wss.handleUpgrade(req, socket, head, (ws) => void this.join(ws, matchId, since, wanted));
  }

  private async join(ws: WebSocket, matchId: string, since: number | null, wanted: number): Promise<void> {
    const lastSeq = this.balls.lastSeq(matchId);
    const fan: Fan = { ws, cursor: Math.min(since ?? lastSeq, lastSeq), waiting: [], alive: true };
    const room = this.rooms.get(matchId) ?? new Set<Fan>();
    this.rooms.set(matchId, room);
    room.add(fan); // subscribe first, then read what was missed
    const chatRoom = this.pickChatRoom(matchId, wanted);
    this.chatRoom(matchId, chatRoom).fans.add(fan);
    // Tell the other servers early when many fans arrive, so together they don't overfill a room.
    if (room.size === 1 || room.size - (this.told.get(matchId) ?? 0) >= this.chatRoomSize / 20) this.announce(matchId);
    ws.on('close', () => {
      room.delete(fan);
      this.chat.get(matchId)?.get(chatRoom)?.fans.delete(fan);
      if (!room.size) this.announce(matchId);
    });
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => { fan.alive = true; });

    ws.send(JSON.stringify({ type: 'welcome', matchId, lastSeq, paused: this.balls.isPaused(matchId), room: chatRoom }));
    try {
      for (const ball of await this.balls.ballsSince(matchId, fan.cursor)) deliver(fan, ball);
      for (const ball of fan.waiting ?? []) deliver(fan, ball);
      fan.waiting = null; // live from here on
    } catch (err) {
      console.error('[ws] replay failed:', (err as Error).message);
      ws.close(1011, 'replay failed'); // the fan retries with the same since
    }
  }

  private elsewhere(matchId: string): Record<string, number>[] {
    const fresh = Date.now() - 3 * PRESENCE_MS;
    return [...this.others].flatMap(([key, o]) => {
      if (o.at < fresh) this.others.delete(key); // that server has gone
      return o.at >= fresh && key.startsWith(`${matchId} `) ? [o.rooms] : [];
    });
  }

  private announce(matchId: string): void {
    const rooms = Object.fromEntries([...(this.chat.get(matchId) ?? [])].flatMap(([n, r]) => (r.fans.size ? [[n, r.fans.size]] : [])));
    this.told.set(matchId, this.count(matchId));
    this.bus.tell('presence', { server: this.id, matchId, rooms });
  }

  /** The room the fan was in if it still has people and space, or else the first with space. */
  private pickChatRoom(matchId: string, wanted: number): number {
    const elsewhere = this.elsewhere(matchId);
    const size = (n: number) => (this.chat.get(matchId)?.get(n)?.fans.size ?? 0) + elsewhere.reduce((sum, r) => sum + (r[n] ?? 0), 0);
    const there = size(wanted);
    if (there > 0 && there < this.chatRoomSize) return wanted;
    let n = 1;
    while (size(n) >= this.chatRoomSize) n++;
    return n;
  }

  private chatRoom(matchId: string, n: number): ChatRoom {
    const rooms = this.chat.get(matchId) ?? new Map<number, ChatRoom>();
    this.chat.set(matchId, rooms);
    const room = rooms.get(n) ?? { fans: new Set(), waiting: [], timer: null };
    rooms.set(n, room);
    return room;
  }

  /** Sends the first message at once; more within the next moment go out together. */
  private sendChat(message: ChatMessage): void {
    if (this.sentChat.has(message.id)) return;
    this.sentChat.add(message.id);
    if (this.sentChat.size > 1000) this.sentChat.delete(this.sentChat.values().next().value!);
    const room = this.chat.get(message.matchId)?.get(message.room);
    if (!room?.fans.size) return;
    room.waiting.push(message);
    if (!room.timer) this.flushChat(message.matchId, room);
  }

  private removeChat(gone: ChatRemoved): void {
    // A message still waiting to go out must not arrive after its removal.
    for (const room of this.chat.get(gone.matchId)?.values() ?? []) {
      room.waiting = room.waiting.filter((m) => m.id !== gone.id && m.user.id !== gone.userId);
    }
    this.broadcast(gone.matchId, gone);
  }

  private flushChat(matchId: string, room: ChatRoom): void {
    room.timer = null;
    const messages = room.waiting.splice(0);
    if (!messages.length) return;
    this.sendAll(room.fans, messages.length === 1 ? messages[0] : { type: 'chats', matchId, messages });
    room.timer = setTimeout(() => this.flushChat(matchId, room), CHAT_GAP_MS);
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
    this.sendAll(this.rooms.get(matchId) ?? [], message);
  }

  private sendAll(fans: Iterable<Fan>, message: object): void {
    const text = JSON.stringify(message);
    for (const { ws } of fans) {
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
