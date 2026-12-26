import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SessionState } from './Account.js';
import { api, ApiError, type Answer } from './api.js';
import { ICONS } from './icons.js';
import { listen, recognizer } from './voice.js';

const IDEAS = ['Who is the top scorer?', 'Which over went for the most runs?', 'What is the biggest partnership?'];
const KEEP = 5;

interface Turn { id: number; question: string; reply: Answer | null; error: string | null }

export function Ask({ matchId, session, offline, open }: { matchId: string; session: SessionState; offline: boolean; open: boolean }) {
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(1);
  const input = useRef<HTMLInputElement>(null);
  const busy = turns.some((t) => !t.reply && !t.error);

  const ask = async (question: string) => {
    if (!question || busy || offline) return;
    const id = nextId.current++;
    const settle = (part: Partial<Turn>) => setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...part } : t)));
    setTurns((all) => [{ id, question, reply: null, error: null }, ...all].slice(0, KEEP));
    setText('');
    try {
      settle({ reply: await api.ask(matchId, session.token, question) });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) session.end();
      settle({ error: (err as Error).message });
      setText((now) => now || question); // so it can be sent again
    }
  };

  const Recognition = recognizer();
  const ears = useRef<ReturnType<typeof listen> | null>(null);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latestAsk = useRef(ask);
  latestAsk.current = ask;
  const speak = () => {
    if (listening) return ears.current?.stop();
    setProblem(null);
    setListening(true);
    ears.current = listen(Recognition!, {
      onText: setText,
      onDone: (question, trouble) => {
        setListening(false);
        setProblem(trouble);
        if (question) void latestAsk.current(question);
      },
    });
  };
  // The microphone is never left on where the fan can't see it.
  useEffect(() => {
    if (!open || offline) ears.current?.cancel();
  }, [open, offline]);
  useEffect(() => {
    const away = () => { if (document.visibilityState === 'hidden') ears.current?.cancel(); };
    document.addEventListener('visibilitychange', away);
    return () => {
      document.removeEventListener('visibilitychange', away);
      ears.current?.cancel();
    };
  }, []);

  return (
    <section className="question" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (listening) speak(); else void ask(text.trim()); }}>
        <label className="sr-only" htmlFor="ask-text">Your question about this match</label>
        <input ref={input} id="ask-text" value={text} onChange={(e) => { setText(e.target.value); setProblem(null); }} readOnly={listening} maxLength={300} placeholder="Runs, wickets, overs…" autoComplete="off" />
        {Recognition && (
          <button type="button" className="button mic" aria-label="Ask by voice" aria-pressed={listening} disabled={busy || offline} onClick={speak}>{ICONS.mic}</button>
        )}
        <button className="button primary" disabled={busy || offline || listening || !text.trim()}>Ask</button>
      </form>
      <p className={problem ? 'form-error' : 'heard'} role="status">{problem ?? (listening ? 'Listening. It’s sent when you stop talking.' : null)}</p>
      {offline && <p className="empty" role="status">You can ask again when you’re back online.</p>}
      {!offline && turns.length === 0 && (
        <ul className="ideas" aria-label="Questions to try">
          {IDEAS.map((q) => <li key={q}><button className="link" onClick={() => { input.current?.focus({ preventScroll: true }); void ask(q); }}>{q}</button></li>)}
        </ul>
      )}
      <ol className="answers" aria-live="polite">
        {turns.map((t) => (
          <li key={t.id}>
            <p className="asked">{t.question}</p>
            {t.error ? <p className="form-error">{t.error}</p> : <p className="answer">{t.reply?.answer ?? 'Checking the scorecard…'}</p>}
            {t.reply?.source === 'ai' && t.reply.facts.length > 0 && (
              <details>
                <summary>Where this comes from</summary>
                <ul>{t.reply.facts.map((f) => <li key={f}>{f}</li>)}</ul>
              </details>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
