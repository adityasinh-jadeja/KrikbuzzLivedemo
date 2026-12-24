import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionState } from './Account.js';
import { api, ApiError, type ChatMessage } from './api.js';

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const when = (d: Date) => (d.toDateString() === new Date().toDateString() ? time.format(d) : `${day.format(d)}, ${time.format(d)}`);

export function Chat({ matchId, room, messages, session, onSent }: {
  matchId: string; room: number; messages: ChatMessage[]; session: SessionState; onSent: (m: ChatMessage) => void;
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
        {messages.length === 0 && <p className="empty">Nobody has said anything yet. Start it off.</p>}
        <ol>
          {messages.map((m) => (
            <li key={m.id} data-me={m.user.id === session.user?.id}>
              <p><b>{m.user.name}</b> <time dateTime={m.createdAt}>{when(new Date(m.createdAt))}</time></p>
              <p className="text">{m.text}</p>
            </li>
          ))}
        </ol>
      </div>
      {session.token ? (
        <form onSubmit={send}>
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} maxLength={300} placeholder="Say something about the match" autoComplete="off" />
          <button className="button primary" disabled={busy || !text.trim()}>Send</button>
        </form>
      ) : (
        <button className="button" onClick={session.askLogin}>Log in to chat</button>
      )}
      <p className="form-error" role="alert">{error}</p>
    </section>
  );
}
