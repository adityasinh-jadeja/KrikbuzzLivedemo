import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ChatMessage, type FanEvent, type InningsSummary, type LeaderboardEntry, type Prediction } from './api.js';
import type { Connection } from './feed.js';

const KEEP = 100;

const merge = (a: ChatMessage[], b: ChatMessage[]) =>
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.id - y.id).slice(-KEEP);

/** Chat, leaderboards, innings reports and the fan's own predictions, kept live by the match feed. */
export function useFans(matchId: string, connection: Connection, room: number, token: string | null, cycle: number | undefined) {
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const newest = useRef(0);
  newest.current = chat.at(-1)?.id ?? 0;
  const [boards, setBoards] = useState<{ current: LeaderboardEntry[]; all: LeaderboardEntry[] }>({ current: [], all: [] });
  const [report, setReport] = useState<InningsSummary>();
  const [mine, setMine] = useState<{ cycle: number; predictions: Prediction[] } | null>(null);

  const onEvent = useCallback((e: FanEvent) => {
    if (e.type === 'chat') setChat((c) => merge(c, [e]));
    else if (e.type === 'chats') setChat((c) => merge(c, e.messages));
    else if (e.type === 'chat_removed') setChat((c) => c.filter((m) => m.id !== e.id && m.user.id !== e.userId));
    else if (e.type === 'summary') setReport(e);
    else setBoards({ current: e.current, all: e.all });
  }, []);

  useEffect(() => setChat([]), [room]);

  // The server's list replaces what was here, so a message hidden while this fan was away goes too.
  const reloadChat = useCallback(async () => {
    const before = newest.current;
    const { messages } = await api.chat(matchId, room);
    return () => setChat((c) => merge(c.filter((m) => m.id > before), messages));
  }, [matchId, room]);

  // Balls are replayed after a drop; chat and leaderboard are simply fetched again.
  useEffect(() => {
    if (connection !== 'live') return;
    let cancelled = false;
    reloadChat().then((show) => !cancelled && show(), () => {});
    api.summaries(matchId).then((r) => !cancelled && r.summaries[0] && setReport(r.summaries[0]), () => {});
    Promise.all([api.leaderboard(matchId, 'current'), api.leaderboard(matchId, 'all')]).then(
      ([current, all]) => !cancelled && setBoards({ current: current.leaderboard, all: all.leaderboard }),
      () => {},
    );
    return () => { cancelled = true; };
  }, [matchId, connection, reloadChat]);

  useEffect(() => setMine(null), [token, cycle]);
  useEffect(() => {
    if (!token || cycle === undefined || connection !== 'live') return;
    let cancelled = false;
    api.myPredictions(matchId, token).then((r) => !cancelled && setMine(r), () => {});
    return () => { cancelled = true; };
  }, [matchId, token, cycle, connection]);

  const addMine = useCallback((p: Prediction & { cycle: number }) => {
    setMine((m) => ({ cycle: p.cycle, predictions: [...(m?.cycle === p.cycle ? m.predictions : []), p] }));
  }, []);
  const refreshChat = useCallback(() => void reloadChat().then((show) => show(), () => {}), [reloadChat]);
  const addChat = useCallback((m: ChatMessage) => setChat((c) => merge(c, [m])), []);

  return { chat, boards, report, mine: mine && mine.cycle === cycle ? mine.predictions : [], onEvent, addMine, addChat, refreshChat };
}
