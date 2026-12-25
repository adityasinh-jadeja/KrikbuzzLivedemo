import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Derived, MatchView } from './match.js';

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The two sides' colours meet at the chance of winning. The side batting is on the left.
 */
export function Seam({ view, derived }: { view: MatchView; derived: Derived }) {
  const { state, cards, names, result, chance } = derived;
  const inn = state.current;
  const batting = inn.battingTeam;
  const fielding = batting === 'A' ? 'B' : 'A';
  const card = cards.find((c) => c.innings === inn.innings);
  const first = inn.innings === 2 ? cards.find((c) => c.innings === 1) : null;
  const needed = inn.target === null ? null : inn.target - inn.runs;

  // Until it is decided nobody is at 0 or 100, however close they get.
  const percent = state.done ? Math.round(chance * 100) : Math.min(99, Math.max(1, Math.round(chance * 100)));

  let situation: string;
  if (result) situation = result;
  else if (needed !== null) situation = `Need ${n(needed, 'run')} from ${n(state.oversPerInnings * 6 - inn.legalBalls, 'ball')}`;
  else if (view.balls.length < 12 && view.previousResult) situation = `Last match: ${view.previousResult.replace(/^\S+ (?=\S+ won)/, '')}`;
  else situation = `Scoring ${(card?.runRate ?? 0).toFixed(2)} an over`;

  const root = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const measure = useCallback(() => {
    const el = root.current!;
    setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
  }, []);
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    const seen = new ResizeObserver(measure);
    seen.observe(root.current!);
    return () => seen.disconnect();
  }, [measure]);

  const { w, h } = size;
  const lean = h * 0.13;
  // A decided match is the winner's colour from edge to edge.
  const x = percent === 100 ? w + lean + 12 : percent === 0 ? -lean - 12 : (w * percent) / 100;

  return (
    <section className="seam" ref={root} aria-label="Score" data-batting={batting}>
      <svg aria-hidden="true" width="100%" height="100%">
        <g className="slide" style={{ transform: `translateX(${x}px)` }}>
          <path className="near" d={`M-4000 0H${lean}L${-lean} ${h}H-4000Z`} />
        </g>
      </svg>
      <div className="side-batting">
        <h2>{names[batting]}</h2>
        <p className="score">
          <span><span className="sr-only">{inn.runs} for {inn.wickets}</span><span aria-hidden="true">{inn.runs}/{inn.wickets}</span></span>
          <small>{card?.overs ?? '0.0'} overs</small>
        </p>
        <p className="situation">{situation}</p>
        <p className="chance"><span><b>{percent}%</b> <span className="to-win">{state.done ? '' : 'to win'}</span></span></p>
      </div>
      <div className="side-fielding">
        <p className="name"><span>{names[fielding].split(' ').at(-1)}{first && <> <b>{first.runs}/{first.wickets}</b></>}</span></p>
        <p className="chance"><span><b>{100 - percent}%</b></span></p>
      </div>
    </section>
  );
}
