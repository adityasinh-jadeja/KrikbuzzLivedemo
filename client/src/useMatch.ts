import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, ApiError, type FanEvent } from './api.js';
import { LiveFeed, type Connection } from './feed.js';
import { caughtUp, reduce, type MatchView } from './match.js';
import { load, save } from './saved.js';

const SAVE_MS = 10_000;
const RETRY_MS = 5_000;
const SLOW_MS = 4_000; // after this long without an answer, show the kept score
const DROPPED_MS = 8_000; // most drops are over sooner, so the page doesn't call them offline

/** Loads the match, then follows it live. Without a signal it shows the last score this browser had. */
export function useMatch(matchId: string) {
  const [view, dispatch] = useReducer(reduce, null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [paused, setPaused] = useState(false);
  const [room, setRoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  /** When the score on screen was last right, or null while it is live. */
  const [asOf, setAsOf] = useState<number | null>(null);
  const eventHandler = useRef<((e: FanEvent) => void) | null>(null);
  const heard = useRef(0);
  const again = useCallback(() => setRound((n) => n + 1), []);
  const retry = useCallback(() => {
    setError(null);
    again();
  }, [again]);

  // While balls are still arriving after a fresh load, the last whole score stays up.
  const whole = useRef<MatchView | null>(null);
  const wholeAt = useRef(0);
  if (view && caughtUp(view)) {
    whole.current = view;
    wholeAt.current = heard.current;
  }
  const shown = whole.current;

  useEffect(() => {
    let cancelled = false;
    let feed: LiveFeed | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let droppedTimer: ReturnType<typeof setTimeout> | undefined;

    const showOld = () => {
      if (!whole.current) {
        const saved = load(window.localStorage, matchId);
        if (!saved) return;
        whole.current = saved.view;
        wholeAt.current = saved.at;
        heard.current = saved.at;
      }
      setAsOf(heard.current);
    };
    const slowTimer = setTimeout(showOld, SLOW_MS);
    const onConnection = (state: Connection) => {
      setConnection(state);
      if (state === 'live') {
        clearTimeout(droppedTimer);
        droppedTimer = undefined;
        heard.current = Date.now();
        setAsOf(null);
      } else droppedTimer ??= setTimeout(showOld, DROPPED_MS);
    };

    api.match(matchId).then(
      (detail) => {
        if (cancelled) return;
        clearTimeout(slowTimer);
        setError(null);
        dispatch({ type: 'load', detail });
        feed = new LiveFeed({
          matchId,
          since: detail.cycleStartSeq - 1, // the whole current match, then live
          onBalls: (balls) => {
            heard.current = Date.now();
            dispatch({ type: 'balls', balls });
          },
          onConnection,
          onPaused: setPaused,
          onRoom: setRoom,
          onCommentary: (lines) => dispatch({ type: 'commentary', lines }),
          onEvent: (e) => eventHandler.current?.(e),
          onReset: retry,
        });
      },
      (err: Error) => {
        if (cancelled) return;
        clearTimeout(slowTimer);
        setError(err.message);
        if (err instanceof ApiError && err.status > 0 && err.status < 500) return;
        showOld();
        retryTimer = setTimeout(again, RETRY_MS);
      },
    );

    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      if (feed) feed.wake();
      else if (retryTimer) again();
    };
    const lost = () => {
      feed?.lost();
      showOld();
    };
    window.addEventListener('online', wake);
    window.addEventListener('offline', lost);
    document.addEventListener('visibilitychange', wake);
    return () => {
      cancelled = true;
      feed?.stop();
      for (const t of [slowTimer, retryTimer, droppedTimer]) clearTimeout(t);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', lost);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [matchId, round, retry, again]);

  // Keeps a copy now and then, and whenever the page is about to go.
  const latest = useRef(view);
  latest.current = view;
  useEffect(() => {
    let kept: MatchView | null = null;
    const keep = () => {
      const now = latest.current;
      if (!now || now === kept) return;
      save(window.localStorage, now, heard.current);
      kept = now;
    };
    const timer = setInterval(keep, SAVE_MS);
    window.addEventListener('pagehide', keep);
    window.addEventListener('offline', keep);
    document.addEventListener('visibilitychange', keep);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', keep);
      window.removeEventListener('offline', keep);
      document.removeEventListener('visibilitychange', keep);
    };
  }, []);

  // Missed balls are replayed after a drop; commentary for balls we already had is fetched.
  useEffect(() => {
    const gap = latest.current?.balls.find((b) => !b.commentary);
    if (connection !== 'live' || !gap) return;
    let cancelled = false;
    api.commentary(matchId, gap.seq - 1).then((r) => !cancelled && dispatch({ type: 'commentary', lines: r.commentary }), () => {});
    return () => { cancelled = true; };
  }, [matchId, connection]);

  // Until the missed balls are in, what is on screen is still the old score, so it keeps its time.
  const old = shown && (asOf ?? (shown === view ? null : wholeAt.current));
  return { view: shown, connection, paused, room, error, retry, eventHandler, asOf: old };
}
