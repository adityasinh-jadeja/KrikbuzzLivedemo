import { caughtUp, derive, type MatchView } from './match.js';

// The last score, kept in the browser so the page still has something to show without a signal.

const KEY = 'krikbuzz.match';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface Saved { view: MatchView; at: number }

/** `at` is when the score was last known to be right. */
export function save(store: Store, view: MatchView, at: number): void {
  if (!caughtUp(view)) return;
  try {
    store.setItem(KEY, JSON.stringify({ at, view }));
  } catch { /* full or blocked: the page works as before, without an offline copy */ }
}

export function load(store: Store, matchId: string): Saved | null {
  try {
    const text = store.getItem(KEY);
    if (!text) return null;
    try {
      const saved = JSON.parse(text) as Saved;
      derive(saved.view); // a copy from an older version of the page may no longer make sense
      if (typeof saved.at !== 'number') throw new Error('no time');
      return saved.view.detail.id === matchId ? saved : null;
    } catch {
      store.removeItem(KEY);
      return null;
    }
  } catch {
    return null;
  }
}

/** "9:41 PM" today, "25 Dec" for an older score. */
export function fromWhen(at: number, now = Date.now()): string {
  const day = new Date(at);
  return day.toDateString() === new Date(now).toDateString()
    ? day.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
