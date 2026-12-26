import { useState } from 'react';
import type { LeaderboardEntry } from './api.js';

export function Leaderboard({ boards, me, offline }: { boards: { current: LeaderboardEntry[]; all: LeaderboardEntry[] }; me?: string; offline: boolean }) {
  const [scope, setScope] = useState<'current' | 'all'>('all');
  const rows = boards[scope];
  return (
    <section className="leaders" aria-labelledby="leaders-title">
      <h2 id="leaders-title">Leaderboard</h2>
      <div className="segments" role="group" aria-label="Leaderboard for">
        <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All matches</button>
        <button aria-pressed={scope === 'current'} onClick={() => setScope('current')}>This match</button>
      </div>
      {rows.length === 0 ? (
        <p className="empty">{offline ? 'The leaderboard loads when you’re back online.' : 'No points yet. Predict the next over to get on the board.'}</p>
      ) : (
        <table className="lines">
          <thead>
            <tr>
              <th scope="col"><abbr title="Rank">#</abbr></th>
              <th scope="col">Fan</th>
              <th scope="col">Exact</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} data-me={r.userId === me}>
                <td>{r.rank}</td>
                <th scope="row">{r.name}{r.userId === me && <span className="you"> (you)</span>}</th>
                <td>{r.exact} of {r.predictions}</td>
                <td><b>{r.points}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
