import { useEffect, useMemo, useState } from 'react';
import { AccountMenu, useSession } from './Account.js';
import { AdminControls } from './AdminControls.js';
import { Ask } from './Ask.js';
import { Board } from './Board.js';
import { Chat } from './Chat.js';
import { Leaderboard } from './Leaderboard.js';
import { OverFeed } from './OverFeed.js';
import { Predict } from './Predict.js';
import { Report } from './Report.js';
import { Scorecard } from './Scorecard.js';
import type { Connection } from './feed.js';
import { derive, mark } from './match.js';
import { useFans } from './useFans.js';
import { useMatch } from './useMatch.js';

const MATCH_ID = 'demo';
const TABS = [['feed', 'Balls'], ['card', 'Card'], ['ask', 'Ask'], ['chat', 'Chat'], ['leaders', 'Leaders']] as const;

export function App() {
  const session = useSession();
  const { view, connection, paused, room, error, retry, eventHandler } = useMatch(MATCH_ID);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('feed');
  const derived = useMemo(() => (view ? derive(view) : null), [view]);
  const last = view?.balls.at(-1);
  const fans = useFans(MATCH_ID, connection, room, session.token, derived?.state.cycle);
  useEffect(() => { eventHandler.current = fans.onEvent; }, [eventHandler, fans.onEvent]);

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
          <Predict matchId={MATCH_ID} view={view} derived={derived} session={session} mine={fans.mine} onPredicted={fans.addMine} />
          <div className="tabs" role="group" aria-label="Show">
            {TABS.map(([id, label]) => (
              <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
          <OverFeed view={view} names={derived.names} />
          <div className="side">
            <Ask matchId={MATCH_ID} session={session} />
            <div data-panel="card">
              <Report summary={fans.report} cycle={derived.state.cycle} />
              <Scorecard derived={derived} />
              {session.user?.role === 'admin' && <AdminControls matchId={MATCH_ID} token={session.token!} />}
            </div>
          </div>
          <div className="fans">
            <Chat matchId={MATCH_ID} room={room} messages={fans.chat} session={session} onSent={fans.addChat} />
            <Leaderboard boards={fans.boards} me={session.user?.id} />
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
