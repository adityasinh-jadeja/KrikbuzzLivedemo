import { BallMark } from './BallMark.js';
import type { Derived } from './match.js';

const surname = (name: string) => name.split(' ').at(-1);

/** The batter on strike against the bowler, and the over so far. */
export function Duel({ derived }: { derived: Derived }) {
  const { state, cards, striker, nonStriker, bowler, faceToFace, thisOver } = derived;
  const batting = cards.find((c) => c.innings === state.current.innings)?.batting;
  const line = (name: string | null) => batting?.find((b) => b.name === name && !b.out);
  const on = line(striker);
  const other = line(nonStriker);
  return (
    <section className="duel" aria-label="Batting and bowling now">
      {state.done || !bowler ? <p className="next">The next match starts in a few seconds.</p> : (
        <div className="facing">
          <div>
            <p className="big">{on?.runs ?? 0}</p>
            <p>{surname(striker!)} <span className="dim">({on?.balls ?? 0})</span></p>
            <p className="dim">{surname(nonStriker!)} {other?.runs ?? 0} ({other?.balls ?? 0})</p>
          </div>
          <p className="met dim">
            <b>{faceToFace!.balls ? `${faceToFace!.runs} off ${faceToFace!.balls}` : 'First ball'}</b> face to face
          </p>
          <div>
            <p className="big"><span aria-hidden="true">{bowler.line?.wickets ?? 0}/{bowler.line?.runs ?? 0}</span><span className="sr-only">{bowler.line?.wickets ?? 0} for {bowler.line?.runs ?? 0}</span></p>
            <p>{surname(bowler.name)}</p>
            <p className="dim">{bowler.line?.overs ?? '0.0'} overs</p>
          </div>
        </div>
      )}
      <div className="this-over">
        <h3>Over {thisOver.number}</h3>
        <ol>{thisOver.balls.map((b) => <li key={b.seq}><BallMark ball={b} /></li>)}</ol>
      </div>
    </section>
  );
}
