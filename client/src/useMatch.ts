import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, type FanEvent } from './api.js';
import { LiveFeed, type Connection } from './feed.js';
import { reduce } from './match.js';

/** Loads the match, then follows it live. */
export function useMatch(matchId: string) {
  const [view, dispatch] = useReducer(reduce, null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const eventHandler = useRef<((e: FanEvent) => void) | null>(null);
  const retry = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    let feed: LiveFeed | null = null;
    setError(null);
    api.match(matchId).then(
      (detail) => {
        if (cancelled) return;
        dispatch({ type: 'load', detail });
        feed = new LiveFeed({
          matchId,
          since: detail.cycleStartSeq - 1, // the whole current match, then live
          onBalls: (balls) => dispatch({ type: 'balls', balls }),
          onConnection: setConnection,
          onPaused: setPaused,
          onEvent: (e) => eventHandler.current?.(e),
          onReset: retry,
        });
      },
      (err: Error) => !cancelled && setError(err.message),
    );
    const wake = () => {
      if (document.visibilityState === 'visible') feed?.wake();
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      cancelled = true;
      feed?.stop();
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [matchId, round, retry]);

  return { view, connection, paused, error, retry, eventHandler };
}
