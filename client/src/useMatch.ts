import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, type FanEvent } from './api.js';
import { LiveFeed, type Connection } from './feed.js';
import { reduce } from './match.js';

/** Loads the match, then follows it live. */
export function useMatch(matchId: string) {
  const [view, dispatch] = useReducer(reduce, null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [paused, setPaused] = useState(false);
  const [room, setRoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const eventHandler = useRef<((e: FanEvent) => void) | null>(null);
  const latest = useRef(view);
  latest.current = view;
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
          onRoom: setRoom,
          onCommentary: (lines) => dispatch({ type: 'commentary', lines }),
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

  // Missed balls are replayed after a drop; commentary for balls we already had is fetched.
  useEffect(() => {
    const gap = latest.current?.balls.find((b) => !b.commentary);
    if (connection !== 'live' || !gap) return;
    let cancelled = false;
    api.commentary(matchId, gap.seq - 1).then((r) => !cancelled && dispatch({ type: 'commentary', lines: r.commentary }), () => {});
    return () => { cancelled = true; };
  }, [matchId, connection]);

  return { view, connection, paused, room, error, retry, eventHandler };
}
