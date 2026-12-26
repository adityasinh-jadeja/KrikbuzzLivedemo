import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionState } from './Account.js';
import { api, ApiError, type BannedFan, type ChatMessage } from './api.js';

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const when = (d: Date) => (d.toDateString() === new Date().toDateString() ? time.format(d) : `${day.format(d)}, ${time.format(d)}`);

export function Chat({ matchId, room, messages, session, onSent, onUnbanned, offline }: {
  matchId: string; room: number; messages: ChatMessage[]; session: SessionState; onSent: (m: ChatMessage) => void; onUnbanned: () => void; offline: boolean;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  // Follow new messages, unless the fan has scrolled up to read.
  useLayoutEffect(() => {
    if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);

  // On phones the list is hidden behind a tab, so go to the newest message when it appears.
  useEffect(() => {
    const el = list.current!;
    const seen = new ResizeObserver(() => { if (atEnd.current) el.scrollTop = el.scrollHeight; });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // Shown to admins only. The server checks the role again on every request.
  const admin = session.user?.role === 'admin' ? session.token : null;
  const [bans, setBans] = useState<BannedFan[]>([]);
  const [done, setDone] = useState('');
  useEffect(() => {
    setBans([]);
    setDone('');
    if (!admin) return;
    let cancelled = false;
    api.bans(matchId, admin).then((r) => !cancelled && setBans(r.bans), () => {});
    return () => { cancelled = true; };
  }, [matchId, admin]);

  const moderate = async (run: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setError(null);
    setDone('');
    try {
      await run();
      setBans((await api.bans(matchId, admin!)).bans);
      setDone(note);
      list.current?.focus(); // the button that was pressed has gone
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) session.end();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const hide = (m: ChatMessage) =>
    confirm(`Hide this message from everyone? This can’t be undone here.\n\n${m.text}`) &&
    moderate(() => api.hide(matchId, admin!, m.id), 'Message hidden.');
  const ban = (m: ChatMessage) =>
    confirm(`Ban ${m.user.name}? Their messages and leaderboard place are hidden, and they can’t chat or predict until you unban them.`) &&
    moderate(() => api.ban(matchId, admin!, m.user.id, true), `${m.user.name} is banned.`);
  const unban = (b: BannedFan) =>
    moderate(async () => { await api.ban(matchId, admin!, b.userId, false); onUnbanned(); }, `${b.name} can chat and predict again.`);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || !session.token || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSent((await api.say(matchId, session.token, text, room)).message);
      setText('');
      atEnd.current = true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) session.end();
      setError((err as Error).message); // the text stays, so it can be edited and sent again
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="chat" aria-labelledby="chat-title">
      <h2 id="chat-title">Fan chat{room > 1 && `, room ${room}`}</h2>
      <div
        className="log"
        ref={list}
        role="log"
        aria-label="Messages"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {messages.length === 0 && <p className="empty">{offline ? 'Messages load when you’re back online.' : 'Nobody has said anything yet. Start it off.'}</p>}
        <ol>
          {messages.map((m) => (
            <li key={m.id} data-me={m.user.id === session.user?.id}>
              <p><b>{m.user.name}</b> {m.user.admin && <span className="badge">Official</span>} <time dateTime={m.createdAt}>{when(new Date(m.createdAt))}</time></p>
              <p className="text">{m.text}</p>
              {admin && (
                <p className="moderate">
                  <button className="link" disabled={busy} aria-label={`Hide message from ${m.user.name}`} onClick={() => hide(m)}>Hide message</button>
                  {m.user.id !== session.user!.id && <button className="link" disabled={busy} aria-label={`Ban user ${m.user.name}`} onClick={() => ban(m)}>Ban user</button>}
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
      {admin && bans.length > 0 && (
        <details className="bans">
          <summary>Banned users ({bans.length})</summary>
          <ul>
            {bans.map((b) => (
              <li key={b.userId}>
                <span>{b.name}</span>
                <button className="link" disabled={busy} aria-label={`Unban ${b.name}`} onClick={() => unban(b)}>Unban</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {session.token ? (
        <form onSubmit={send}>
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} maxLength={300} placeholder="Say something about the match" autoComplete="off" />
          <button className="button primary" disabled={busy || offline || !text.trim()}>Send</button>
        </form>
      ) : (
        <button className="button" disabled={offline} onClick={session.askLogin}>Log in to chat</button>
      )}
      <p className="form-error" role="alert">{error}</p>
      {admin && <p className="done" role="status">{done}</p>}
    </section>
  );
}
