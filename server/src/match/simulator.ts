import { randomDelivery, type Rng } from '../cricket/outcomes.js';
import type { MatchService } from './service.js';

/**
 * Drives the always-live demo match: one delivery every intervalMs (at most 3 s),
 * starting a new cycle the moment a match ends, forever.
 */
export class Simulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private failures = 0;

  constructor(
    private matches: MatchService,
    private matchId: string,
    private intervalMs: number,
    private rng: Rng = Math.random,
  ) {}

  status() {
    return { matchId: this.matchId, running: this.running, intervalMs: this.intervalMs };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.matches.setStatus(this.matchId, 'live');
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.matches.setStatus(this.matchId, 'paused');
  }

  setInterval(ms: number): void {
    this.intervalMs = Math.min(3000, Math.max(200, Math.round(ms)));
  }

  /** Abandons the current match and starts a fresh cycle (seq keeps increasing). */
  async reset(): Promise<void> {
    await this.matches.startNextCycle(this.matchId);
  }

  private schedule(delay: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  private async tick(): Promise<void> {
    if (this.ticking || !this.running) return;
    this.ticking = true;
    const started = Date.now();
    try {
      if (this.matches.isFinished(this.matchId)) await this.matches.startNextCycle(this.matchId);
      await this.matches.recordDelivery(this.matchId, randomDelivery(this.rng));
      this.failures = 0;
    } catch (err) {
      this.failures += 1;
      console.error(`[simulator] tick failed (${this.failures} in a row):`, (err as Error).message);
    } finally {
      this.ticking = false;
      // Subtract the time the write took so balls stay on a steady beat.
      const elapsed = Date.now() - started;
      this.schedule(this.failures ? Math.min(2000, 250 * this.failures) : Math.max(0, this.intervalMs - elapsed));
    }
  }
}
