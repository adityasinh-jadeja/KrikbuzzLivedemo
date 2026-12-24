import { useState } from 'react';
import { api, ApiError } from './api.js';

/** Shown to admins only. The server checks the role again on every request. */
export function AdminControls({ matchId, token, onExpired }: { matchId: string; token: string; onExpired: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (body: Parameters<typeof api.simulate>[2], done: string) => {
    setBusy(true);
    try {
      await api.simulate(matchId, token, body);
      setNote(done);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onExpired();
      setNote((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin" aria-labelledby="admin-title">
      <h2 id="admin-title">Match controls</h2>
      <div className="row">
        <button className="button" disabled={busy} onClick={() => run({ action: 'start' }, 'Match resumed.')}>Resume match</button>
        <button className="button" disabled={busy} onClick={() => run({ action: 'stop' }, 'Match paused.')}>Pause match</button>
        <button className="button" disabled={busy} onClick={() => confirm('Abandon this match and start a new one for every fan?') && run({ action: 'reset' }, 'New match started.')}>Start new match</button>
      </div>
      <label>
        Time between balls
        <select defaultValue="" disabled={busy} onChange={(e) => run({ action: 'speed', intervalMs: Number(e.target.value) }, 'Speed changed.')}>
          <option value="" disabled>Choose</option>
          <option value="500">0.5 seconds</option>
          <option value="1000">1 second</option>
          <option value="2500">2.5 seconds</option>
        </select>
      </label>
      <p role="status">{note}</p>
    </section>
  );
}
