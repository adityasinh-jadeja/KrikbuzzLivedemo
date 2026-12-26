import { useEffect, useMemo, useState } from 'react';
import { AccountMenu, useSession } from './Account.js';
import { AdminControls } from './AdminControls.js';
import { Alerts } from './Alerts.js';
import { Ask } from './Ask.js';
import { Chat } from './Chat.js';
import { Duel } from './Duel.js';
import { Leaderboard } from './Leaderboard.js';
import { EarlierOvers, ThisOver } from './OverFeed.js';
import { Predict } from './Predict.js';
import { fromWhen } from './saved.js';
import { Scorecard } from './Scorecard.js';
import { Seam } from './Seam.js';
import { ICONS } from './icons.js';
import type { Connection } from './feed.js';
import { derive, mark } from './match.js';
import { useFans } from './useFans.js';
import { useMatch } from './useMatch.js';
import { useLayout, type Layout } from './useLayout.js';
import { Worm } from './Worm.js';

const MATCH_ID = 'demo';

type Tab = 'live' | 'card' | 'overs' | 'graph' | 'ask' | 'chat' | 'leaders';
const LABEL: Record<Tab, string> = { live: 'Live', card: 'Card', overs: 'Overs', graph: 'Graph', ask: 'Ask', chat: 'Chat', leaders: 'Leaders' };
// A phone shows one thing at a time. Wider screens keep the live column, and the widest keep the chat, always in view.
const TABS: Record<Layout, Tab[]> = {
  phone: ['live', 'card', 'ask', 'chat', 'leaders'],
  tablet: ['card', 'overs', 'graph', 'ask', 'chat', 'leaders'],
  desktop: ['card', 'overs', 'graph', 'ask', 'leaders'],
};

export function App() {
  const session = useSession();
  const { view, connection, paused, room, error, retry, eventHandler, asOf } = useMatch(MATCH_ID);
  const offline = asOf !== null;
  const [tab, setTab] = useState<Tab>('live');
  const derived = useMemo(() => (view ? derive(view) : null), [view]);
  const last = view?.balls.at(-1);
  const fans = useFans(MATCH_ID, connection, room, session.token, derived?.state.cycle);
  useEffect(() => { eventHandler.current = fans.onEvent; }, [eventHandler, fans.onEvent]);

  // Screen readers hear wickets, boundaries and the end of an over, not every ball.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!last || offline) return;
    const m = mark(last);
    const overDone = last.isLegal && last.ballInOver === 6;
    if (m.tone === 'wicket' || m.tone === 'boundary' || overDone) {
      setAnnouncement(`${m.words}. ${last.battingTeam} ${last.score.runs} for ${last.score.wickets}${overDone ? `, end of over ${last.over}` : ''}.`);
    }
  }, [last, offline]);

  const layout = useLayout();
  const phone = layout === 'phone';
  // Turning a phone or resizing a window can take a tab away, so fall back to the first one.
  const open = TABS[layout].includes(tab) ? tab : TABS[layout][0];
  const shown = (id: Tab) => open === id || (phone && open === 'live' && (id === 'overs' || id === 'graph')) || (!phone && id === 'live') || (layout === 'desktop' && id === 'chat');
  const show = (id: Tab) => {
    setTab(id);
    if (phone) window.scrollTo(0, 0);
  };

  return (
    <>
      <a className="skip" href="#main">Skip to the match</a>
      <div className="ground" data-open={open} data-offline={offline}>
        <header className="top">
          <div className="title">
            <h1 className="brand">Krikbuzz Live</h1>
            {view && <ConnectionNote connection={connection} paused={paused} asOf={asOf} />}
          </div>
          {view && derived && <Alerts matchId={MATCH_ID} cycle={derived.state.cycle} finished={derived.state.done} />}
          <AccountMenu session={session} />
        </header>
        {view && derived ? <Seam view={view} derived={derived} /> : (
          <div className="seam waiting" role="status">
            <p>{error ?? 'Loading the match…'}</p>
            {error && <button className="button on-board" onClick={retry}>Try again</button>}
          </div>
        )}
      </div>

      {view && derived && (
        <main id="main" tabIndex={-1}>
          <div className="now" hidden={!shown('live')}>
            <Duel derived={derived} />
            <Predict matchId={MATCH_ID} view={view} derived={derived} session={session} mine={fans.mine} onPredicted={fans.addMine} offline={offline} />
            <ThisOver view={view} />
          </div>
          <div className="tabs" role="group" aria-label="Show">
            {TABS[layout].map((id) => (
              <button key={id} aria-pressed={open === id} onClick={() => show(id)}>{phone && ICONS[id]}{LABEL[id]}</button>
            ))}
          </div>
          <div className="panel" hidden={!(['card', 'overs', 'graph', 'ask', 'leaders'] as Tab[]).some(shown)}>
            <div hidden={!shown('card')}>
              <Scorecard derived={derived} report={fans.report} offline={offline} />
              {session.user?.role === 'admin' && <AdminControls matchId={MATCH_ID} token={session.token!} onExpired={session.end} />}
            </div>
            <div hidden={!shown('graph')}>
              <section className="graph" aria-labelledby="graph-title"><h2 id="graph-title">Runs so far</h2><Worm view={view} derived={derived} /></section>
            </div>
            <div hidden={!shown('overs')}><EarlierOvers view={view} /></div>
            <div hidden={!shown('ask')}><Ask matchId={MATCH_ID} session={session} offline={offline} open={shown('ask')} /></div>
            <div hidden={!shown('leaders')}><Leaderboard boards={fans.boards} me={session.user?.id} offline={offline} /></div>
          </div>
          <div className="talk" hidden={!shown('chat')}>
            <Chat matchId={MATCH_ID} room={room} messages={fans.chat} session={session} onSent={fans.addChat} onUnbanned={fans.refreshChat} offline={offline} />
          </div>
        </main>
      )}
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </>
  );
}

function ConnectionNote({ connection, paused, asOf }: { connection: Connection; paused: boolean; asOf: number | null }) {
  if (asOf !== null) {
    return <span className="connection" data-live={false} role="status"><span className="wide">Offline. </span>Score from {fromWhen(asOf)}<span className="more">. It will catch up when you’re back online.</span></span>;
  }
  // A paused match sends nothing, so the feed quietly reconnects now and then: keep saying "paused".
  const text = paused ? 'Match paused' : connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting';
  return <span className="connection" data-live={!paused && connection === 'live'} role="status">{text}{text === 'Reconnecting' && <span className="more">. Missed balls will fill in.</span>}</span>;
}
