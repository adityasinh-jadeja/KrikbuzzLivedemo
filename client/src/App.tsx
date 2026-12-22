import { useEffect, useMemo, useState } from 'react';
import { AccountMenu, useSession } from './Account.js';
import { AdminControls } from './AdminControls.js';
import { Board } from './Board.js';
import { OverFeed } from './OverFeed.js';
import { Scorecard } from './Scorecard.js';
import type { Connection } from './feed.js';
import { derive, mark } from './match.js';
import { useMatch } from './useMatch.js';

const MATCH_ID = 'demo';

export function App() {
  const session = useSession();
  const { view, connection, paused, error, retry } = useMatch(MATCH_ID);
  const [tab, setTab] = useState<'feed' | 'card'>('feed');
  const derived = useMemo(() => (view ? derive(view) : null), [view]);
  const last = view?.balls.at(-1);

  // Screen readers hear wickets, boundaries and the end of an over, not every ball.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!last) return;
    const m = mark(last);
    const overDone = last.isLegal && last.ballInOver === 6;
    if (m.tone === 'wicket' || m.tone === 'boundary' || overDone) {
      setAnnouncement(`${m.words}. ${last.battingTeam} ${last.score.runs} for ${last.score.wickets}${overDone ? `, end of over ${last.over}` : ''}.`);
    }
  }, [last]);

  return (
    <>
      <a className="skip" href="#main">Skip to the match</a>
      <div className="ground">
        <header className="top">
          <h1 className="brand">Krikbuzz Live</h1>
          {view && <ConnectionNote connection={connection} paused={paused} />}
          <AccountMenu session={session} />
        </header>
        {view && derived ? (
          <Board view={view} derived={derived} />
        ) : (
          <div className="board board-empty" role="status">
            {error ? (
              <>
                <p>{error}</p>
                <button className="button on-board" onClick={retry}>Try again</button>
              </>
            ) : (
              <p>Loading the match…</p>
            )}
          </div>
        )}
      </div>

      {view && derived && (
        <main id="main" data-tab={tab}>
          <div className="tabs" role="group" aria-label="Show">
            <button aria-pressed={tab === 'feed'} onClick={() => setTab('feed')}>Ball by ball</button>
            <button aria-pressed={tab === 'card'} onClick={() => setTab('card')}>Scorecard</button>
          </div>
          <OverFeed view={view} names={derived.names} />
          <div className="side">
            <Scorecard derived={derived} />
            {session.user?.role === 'admin' && <AdminControls matchId={MATCH_ID} token={session.token!} />}
          </div>
        </main>
      )}
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </>
  );
}

function ConnectionNote({ connection, paused }: { connection: Connection; paused: boolean }) {
  // A paused match sends nothing, so the feed quietly reconnects now and then: keep saying "paused".
  const text = paused ? 'Match paused' : connection === 'live' ? 'Live' : 'Reconnecting. Missed balls will fill in.';
  return <span className="connection" data-live={!paused && connection === 'live'} role="status">{text}</span>;
}
