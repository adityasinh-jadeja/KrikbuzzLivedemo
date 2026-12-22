import { mark, type Derived, type MatchView } from './match.js';
import type { Ball } from './api.js';

/** Digits hang on separate plates, like a hand-operated ground scoreboard. */
function Plates({ value, small }: { value: number; small?: boolean }) {
  const digits = String(value).split('');
  return (
    <span className={small ? 'plates small' : 'plates'} aria-hidden="true">
      {digits.map((d, i) => (
        // Keyed by place and digit, so only a plate that changes is swapped.
        <span className="plate" key={`${digits.length - i}-${d}`}><span>{d}</span></span>
      ))}
    </span>
  );
}

export function BallMark({ ball }: { ball: Ball }) {
  const m = mark(ball);
  return (
    <span className="mark" data-tone={m.tone}>
      <span aria-hidden="true">{m.text}</span>
      <span className="sr-only">{m.words}</span>
    </span>
  );
}

export function Board({ view, derived }: { view: MatchView; derived: Derived }) {
  const { state, cards, names, result } = derived;
  const inn = state.current;
  const card = cards.find((c) => c.innings === inn.innings);
  const first = inn.innings === 2 ? cards.find((c) => c.innings === 1) : null;
  const overs = card?.overs ?? '0.0';
  const ballsLeft = state.oversPerInnings * 6 - inn.legalBalls;
  const needed = inn.target === null ? null : inn.target - inn.runs;
  const batter = (name: string | null) => card?.batting.find((b) => b.name === name && !b.out);
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

  let situation: string;
  if (result) situation = result;
  else if (needed !== null) situation = `Need ${n(needed, 'run')} from ${n(ballsLeft, 'ball')}`;
  else if (view.balls.length < 12 && view.previousResult) situation = `Last match: ${view.previousResult}`;
  else situation = `First innings, ${state.oversPerInnings} overs a side`;

  return (
    <section className="board" aria-label="Scoreboard">
      <div className="total">
        <h2>{names[inn.battingTeam]}</h2>
        <p className="score">
          <span className="sr-only">{inn.runs} for {inn.wickets}</span>
          <Plates value={inn.runs} />
          <Plates value={inn.wickets} small />
        </p>
        <p className="situation">{situation}</p>
      </div>

      <dl className="figures">
        <div><dt>Overs</dt><dd>{overs}</dd></div>
        <div><dt>Run rate</dt><dd>{(card?.runRate ?? 0).toFixed(2)}</dd></div>
        {inn.target !== null && <div><dt>Target</dt><dd>{inn.target}</dd></div>}
        {first && <div className="wide"><dt>{names[first.battingTeam]}</dt><dd>{first.runs}/{first.wickets}</dd></div>}
      </dl>

      <div className="middle">
        <table className="crease">
          <caption className="sr-only">Batting and bowling now</caption>
          <thead className="sr-only"><tr><th>Player</th><th>Figures</th></tr></thead>
          <tbody>
            {[derived.striker, derived.nonStriker].map((name, i) => {
              if (!name) return null;
              const line = batter(name);
              return (
                <tr key={name}>
                  <th scope="row">{name}{i === 0 && <span className="strike"> on strike</span>}</th>
                  <td>{line?.runs ?? 0} <small>({line?.balls ?? 0})</small></td>
                </tr>
              );
            })}
            {derived.bowler && (
              <tr className="bowler">
                <th scope="row">{derived.bowler.name}<span className="strike"> bowling</span></th>
                <td>{derived.bowler.line?.wickets ?? 0}/{derived.bowler.line?.runs ?? 0} <small>({derived.bowler.line?.overs ?? '0.0'})</small></td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="this-over">
          <h3>Over {derived.thisOver.number}</h3>
          <ol>{derived.thisOver.balls.map((b) => <li key={b.seq}><BallMark ball={b} /></li>)}</ol>
        </div>
      </div>
    </section>
  );
}
