import { randomDelivery, type Rng } from '../cricket/outcomes.js';
import { StaleStateError, type MatchService } from './service.js';

const POLL_MS = 500; // how often a standby instance looks for new balls
const TAKEOVER_MARGIN_MS = 750;

/**
 * Drives the always-live demo match: one delivery every intervalMs (at most 3 s),
 * starting a new cycle the moment a match ends, forever.
 *
 * Several instances may run at once (a deploy overlaps old and new). Only one bowls:
 * the others stand by, copy its balls from the database, and take over if it goes quiet.
 */
export class Simulator {
  private timer: NodeJS.Timeout | null = null;
  private looping = false;
  private inFlight: Promise<void> | null = null;
  private failures = 0;
  private standby = true;
  private lastBallSeenAt = 0;
  /** Called when an admin changes the speed here, so other servers can follow. */
  onSpeed: ((intervalMs: number) => void) | null = null;

  constructor(
    private matches: MatchService,
    private matchId: string,
    private intervalMs: number,
    private rng: Rng = Math.random,
  ) {}

  status() {
    return {
      matchId: this.matchId,
      running: this.looping && !this.matches.isPaused(this.matchId),
      intervalMs: this.intervalMs,
    };
  }

  /** Resumes the match (for every instance) and makes sure this instance's loop is running. */
  async start(): Promise<void> {
    await this.matches.setPaused(this.matchId, false);
    if (this.looping) return;
    this.looping = true;
    this.standby = true; // listen first: another instance may already be bowling
    this.lastBallSeenAt = Date.now();
    this.schedule(POLL_MS);
  }

  /** Admin pause: stops the match on every instance until start() is called. */
  async stop(): Promise<void> {
    await this.matches.setPaused(this.matchId, true);
  }

  /** Shutdown: stops this instance only, after any ball being written has landed. */
  async halt(): Promise<void> {
    this.looping = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.inFlight;
  }

  /** Admin speed change, passed on to whichever server is bowling. */
  changeSpeed(ms: number): void {
    this.setInterval(ms);
    this.onSpeed?.(this.intervalMs);
  }

  setInterval(ms: number): void {
    this.intervalMs = Math.min(3000, Math.max(200, Math.round(ms)));
  }

  /** Abandons the current match and starts a fresh cycle (seq keeps increasing). */
  async reset(): Promise<void> {
    await this.matches.sync(this.matchId);
    await this.matches.startNextCycle(this.matchId);
  }

  private schedule(delay: number): void {
    if (!this.looping) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.tick();
    }, delay);
  }

  private async tick(): Promise<void> {
    const started = Date.now();
    let next = POLL_MS;
    try {
      if (this.standby ? await this.shouldTakeOver() : true) {
        this.standby = false;
        if (this.matches.isFinished(this.matchId)) await this.matches.startNextCycle(this.matchId);
        await this.matches.recordDelivery(this.matchId, randomDelivery(this.rng));
        // Subtract the time the write took so balls stay on a steady beat.
        next = Math.max(0, this.intervalMs - (Date.now() - started));
      }
      this.failures = 0;
    } catch (err) {
      if (err instanceof StaleStateError) {
        // Someone else bowled, reset or paused the match: step back and catch up.
        this.standby = true;
        this.lastBallSeenAt = Date.now();
        next = 0;
      } else {
        this.failures += 1;
        console.error(`[simulator] tick failed (${this.failures} in a row):`, (err as Error).message);
        next = Math.min(2000, 250 * this.failures);
      }
    }
    this.schedule(next);
  }

  private async shouldTakeOver(): Promise<boolean> {
    const newBalls = await this.matches.sync(this.matchId);
    if (newBalls > 0) this.lastBallSeenAt = Date.now();
    if (this.matches.isPaused(this.matchId)) return false;
    return Date.now() - this.lastBallSeenAt >= this.intervalMs + TAKEOVER_MARGIN_MS;
  }
}
