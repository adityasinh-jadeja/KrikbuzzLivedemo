import { useEffect, useMemo, useState } from 'react';
import { firstOpenOver, pointsFor, type Bucket } from '../../server/src/cricket/predictions.js';
import type { SessionState } from './Account.js';
import { api, ApiError, type Prediction } from './api.js';
import { byOver, overFinished, type Derived, type MatchView } from './match.js';

const LABEL: Record<Bucket, string> = { '0-5': '0–5', '6-10': '6–10', '11+': '11+' };

interface Props {
  matchId: string;
  view: MatchView;
  derived: Derived;
  session: SessionState;
  mine: Prediction[];
  onPredicted: (p: Prediction & { cycle: number }) => void;
  offline: boolean;
}

export function Predict({ matchId, view, derived, session, mine, onPredicted, offline }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = firstOpenOver(derived.state, view.balls.at(-1));
  const key = open && `${open.innings}-${open.over}`;
  const chosen = open && mine.find((p) => p.innings === open.innings && p.over === open.over);
  useEffect(() => { setError(null); }, [key]);

  // Points show the moment an over ends, worked out by the same rules the server uses.
  const results = useMemo(() => {
    const overs = byOver(view.balls);
    return mine
      .map((p) => {
        const o = overs.find((x) => x.innings === p.innings && x.over === p.over);
        if (!o) return null;
        const done = overFinished(o);
        return { ...p, runs: o.runs, done, points: done ? pointsFor(p.bucket, o.runs) : null };
      })
      .filter((r) => r !== null)
      .reverse();
  }, [mine, view.balls]);
  const total = results.reduce((n, r) => n + (r.points ?? 0), 0);

  const predict = async (bucket: Bucket) => {
    if (!open) return;
    if (!session.token) return session.askLogin();
    setBusy(true);
    setError(null);
    try {
      onPredicted((await api.predict(matchId, session.token, { ...open, bucket })).prediction);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) session.end();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const team = open && open.innings !== derived.state.current.innings ? ' of the chase' : '';
  const latest = results.find((r) => r.done);
  return (
    <section className="predict" aria-labelledby="predict-title">
      <h2 id="predict-title">{open ? `How many runs in over ${open.over}${team}?` : 'Predictions reopen next match'}</h2>
      <div className="choices" role="group" aria-labelledby="predict-title">
        {(Object.keys(LABEL) as Bucket[]).map((b) => (
          <button
            key={b}
            aria-pressed={chosen?.bucket === b}
            disabled={!open || busy || offline || !!chosen}
            onClick={() => predict(b)}
          >
            {LABEL[b]}
          </button>
        ))}
      </div>
      <p className="rule" role="status">
        {error ? <span className="form-error">{error}</span>
          : offline ? 'You can predict again when you’re back online.'
          : !open ? 'It starts in a few seconds.'
          : chosen ? `You’re in for over ${open.over}: ${LABEL[chosen.bucket]}.`
          : '10 points if you’re right, 3 if you’re one off.'}
      </p>
      {session.user && (
        <p className="picks">
          {latest
            ? <>Over {latest.over} went for {latest.runs}: <b data-points={latest.points}>+{latest.points}</b> Total {total} point{total === 1 ? '' : 's'}.</>
            : 'Points appear when your over ends.'}
        </p>
      )}
    </section>
  );
}
