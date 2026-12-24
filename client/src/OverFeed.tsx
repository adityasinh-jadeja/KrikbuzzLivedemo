import { memo, useMemo, useState } from 'react';
import type { Ball } from './api.js';
import { BallMark } from './BallMark.js';
import { byOver, mark, swing, type MatchView, type OverGroup } from './match.js';

const LEGAL_BALLS = 6;
const RECENT = 10; // overs listed before the rest are asked for
const WORTH_SAYING = 3; // points of win chance

const surname = (name: string) => name.split(' ').at(-1)!;
const isLegal = (b: Ball) => b.extras?.type !== 'wide' && b.extras?.type !== 'noball';

/**
 * The over being bowled, with a slot for each ball that fills from the top.
 * A new ball takes a waiting slot instead of pushing everything below it down the page.
 */
export function ThisOver({ view }: { view: MatchView }) {
  const now = useMemo(() => byOver(view.balls)[0], [view.balls]);
  return (
    <section className="feed current" aria-labelledby="feed-title">
      <h2 id="feed-title" className="head">
        <span className="number">{now ? `Over ${now.over}` : 'Over 1'}</span>
        {now && <><span className="by">{now.bowler}</span><Made over={now} /></>}
      </h2>
      {now ? <Deliveries over={now} view={view} slots /> : <p className="empty">The first ball is about to be bowled.</p>}
    </section>
  );
}

/** The overs already bowled, one line each. Open one to read it ball by ball. */
export function EarlierOvers({ view }: { view: MatchView }) {
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  const rows = useMemo(() => pastRows(byOver(view.balls)), [view.balls]);
  return (
    <section className="feed past" aria-labelledby="past-title">
      <h2 id="past-title">Earlier overs</h2>
      {rows.length === 0 && <p className="empty">Overs appear here once they are bowled.</p>}
      {(all ? rows : rows.slice(0, RECENT)).map((o) => 'target' in o ? (
        <p className="break" key="break"><b>Innings break</b> {o.team} {o.score}, target {o.target}</p>
      ) : (
        <section className="over" key={o.key} aria-label={`Over ${o.over}`}>
          <h3>
            <button className="head" aria-expanded={!!opened[o.key]} onClick={() => setOpened((t) => ({ ...t, [o.key]: !t[o.key] }))}>
              <span className="number">Over {o.over}</span>
              {opened[o.key]
                ? <span className="by">{o.bowler}</span>
                : <span className="marks">{[...o.balls].reverse().map((b) => <BallMark key={b.seq} ball={b} />)}</span>}
              <Made over={o} />
            </button>
          </h3>
          {opened[o.key] && <Deliveries over={o} view={view} />}
        </section>
      ))}
      {rows.length > RECENT && (
        <button className="button" onClick={() => setAll(!all)}>{all ? 'Show fewer overs' : 'Show all overs'}</button>
      )}
    </section>
  );
}

const Made = ({ over }: { over: OverGroup }) => <span className="made">{over.runs} run{over.runs === 1 ? '' : 's'}</span>;

/** Earlier overs, with the innings break as a line of its own between the two innings. */
function pastRows([now, ...past]: OverGroup[]) {
  return past.flatMap((o, i) => {
    const after = past[i - 1] ?? now;
    if (after.innings === o.innings) return [o];
    const { battingTeam, score } = o.balls[0];
    return [{ team: surname(battingTeam), score: `${score.runs}/${score.wickets}`, target: after.balls[0].score.target }, o];
  });
}

function Deliveries({ over, view, slots }: { over: OverGroup; view: MatchView; slots?: boolean }) {
  const waiting = slots ? Math.max(0, LEGAL_BALLS - over.balls.filter(isLegal).length) : 0;
  return (
    <ol>
      {[...over.balls].reverse().map((b) => <Delivery key={b.seq} ball={b} moved={swing(view.balls, b.seq, view.detail.oversPerInnings)} />)}
      {Array.from({ length: waiting }, (_, i) => <li className="delivery" key={`slot-${i}`} aria-hidden="true"><span className="mark" /></li>)}
    </ol>
  );
}

/** The commentary line replaces the plain words when it arrives, so nothing is said twice and the row keeps its height. */
const Delivery = memo(function Delivery({ ball, moved }: { ball: Ball; moved: number }) {
  const m = mark(ball);
  const text = ball.commentary?.text ?? `${m.words}.`;
  const batter = surname(ball.batter.name);
  return (
    <li className="delivery" data-tone={m.tone}>
      <BallMark ball={ball} />
      <p className="line">{text}{!text.includes(batter) && <span className="who"> {ball.batter.name}</span>}</p>
      {Math.abs(moved) >= WORTH_SAYING && (
        <p className="moved"><span aria-hidden="true">{moved > 0 ? '+' : '−'}{Math.abs(moved)}%</span><span className="sr-only">Win chance {moved > 0 ? 'up' : 'down'} {Math.abs(moved)}%</span></p>
      )}
      <p className="after">{ball.over - 1}.{ball.ballInOver}<b>{ball.score.runs}/{ball.score.wickets}</b></p>
    </li>
  );
});
