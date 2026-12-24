import { memo, useMemo, useState } from 'react';
import type { Ball } from './api.js';
import { BallMark } from './Board.js';
import { byOver, mark, type MatchView } from './match.js';

const PAGE = 5;

export function OverFeed({ view, names }: { view: MatchView; names: { A: string; B: string } }) {
  const [shown, setShown] = useState(PAGE);
  const overs = useMemo(() => byOver(view.balls), [view.balls]);
  const surname = (name: string) => name.split(' ').at(-1);

  return (
    <section className="feed" data-panel="feed" aria-labelledby="feed-title">
      <h2 id="feed-title">Ball by ball</h2>
      {overs.length === 0 && <p className="empty">The first ball is about to be bowled.</p>}
      {overs.slice(0, shown).map((o, i) => (
        <section className="over" key={o.key} aria-label={`Over ${o.over}`}>
          <header>
            <h3>Over {o.over}</h3>
            <p>
              {o.runs} run{o.runs === 1 ? '' : 's'}{o.wickets > 0 && `, ${o.wickets} wicket${o.wickets === 1 ? '' : 's'}`}
              <span className="by"> {o.bowler}</span>
            </p>
          </header>
          <ol reversed>{o.balls.map((b) => <Delivery key={b.seq} ball={b} surname={surname} />)}</ol>
          {o.innings === 2 && overs[i + 1]?.innings === 1 && (
            <p className="break">Innings break. {overs[i + 1].balls[0].battingTeam} made {overs[i + 1].balls[0].score.runs}/{overs[i + 1].balls[0].score.wickets}, and {names.A === o.balls[0].battingTeam ? names.A : names.B} need {o.balls[0].score.target} to win.</p>
          )}
        </section>
      ))}
      {overs.length > shown && (
        <button className="button" onClick={() => setShown((n) => n + PAGE)}>Show earlier overs</button>
      )}
    </section>
  );
}

const Delivery = memo(function Delivery({ ball, surname }: { ball: Ball; surname: (n: string) => string | undefined }) {
  const m = mark(ball);
  return (
    <li className="delivery" data-tone={m.tone}>
      <span className="when">{ball.over - 1}.{ball.ballInOver}</span>
      <BallMark ball={ball} />
      <p>
        <span aria-hidden="true" className="words">{m.words}</span>
        <span className="who">{surname(ball.bowler.name)} to {surname(ball.batter.name)}</span>
        {ball.commentary && <span className="line">{ball.commentary.text}</span>}
      </p>
      <span className="after">{ball.score.runs}/{ball.score.wickets}</span>
    </li>
  );
});
