import { useEffect, useMemo, useState } from 'react';
import { firstOpenOver, pointsFor, type Bucket } from '../../server/src/cricket/predictions.js';
import type { SessionState } from './Account.js';
import { api, ApiError, type Prediction } from './api.js';
import { byOver, overFinished, type Derived, type MatchView } from './match.js';

const LABEL: Record<Bucket, string> = { '0-5': '0 to 5', '6-10': '6 to 10', '11+': '11 or more' };
const SAID: Record<Bucket, string> = { '0-5': '0 to 5', '6-10': '6 to 10', '11+': '11+' };

interface Props {
  matchId: string;
  view: MatchView;
  derived: Derived;
  session: SessionState;
  mine: Prediction[];
  onPredicted: (p: Prediction & { cycle: number }) => void;
}

export function Predict({ matchId, view, derived, session, mine, onPredicted }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = firstOpenOver(derived.state, view.balls.at(-1));
  const key = open && `${open.innings}-${open.over}`;
  const chosen = open && mine.find((p) => p.innings === open.innings && p.over === open.over);
  useEffect(() => setError(null), [key]);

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
  return (
    <section className="predict" aria-labelledby="predict-title">
      <div className="ask">
        {open ? (
          <>
            <h2 id="predict-title">How many runs in over {open.over}{team}?</h2>
            <div className="choices" role="group" aria-labelledby="predict-title">
              {(Object.keys(LABEL) as Bucket[]).map((b) => (
                <button key={b} aria-pressed={chosen?.bucket === b} disabled={busy || !!chosen} onClick={() => predict(b)}>
                  {LABEL[b]}
                </button>
              ))}
            </div>
            <p className="rule" role="status">
              {error ? <span className="form-error">{error}</span>
                : chosen ? `You’re in for over ${open.over}: ${SAID[chosen.bucket]}.`
                : 'Pick before the first ball. 10 points if you’re right, 3 if you’re one off.'}
            </p>
          </>
        ) : (
          <>
            <h2 id="predict-title">Predictions open again in the next match</h2>
            <p className="rule">It starts in a few seconds.</p>
          </>
        )}
      </div>
      {results.length > 0 && (
        <div className="picks">
          <h3>Your picks, {total} point{total === 1 ? '' : 's'}</h3>
          <ul>
            {results.slice(0, 3).map((r) => (
              <li key={`${r.innings}-${r.over}`}>
                <span>Over {r.over}</span>
                <span>said {SAID[r.bucket]}, {r.done ? `went for ${r.runs}` : `${r.runs} so far`}</span>
                <b data-points={r.points ?? ''}>{r.points === null ? '' : `+${r.points}`}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
