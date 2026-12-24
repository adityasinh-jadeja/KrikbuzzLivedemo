import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Derived, MatchView } from './match.js';

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const STITCH = 13; // px between stitches
const CLEAR = 8; // px kept clear of stitches around words

interface Box { x: number; y: number; w: number; h: number }

/**
 * The two sides' colours meet at the seam of a cricket ball, and the seam sits at the chance of winning.
 * The side batting is on the left. Stitches pass behind the words, so the score is always easy to read.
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
  const [words, setWords] = useState<Box[]>([]);
  const measure = useCallback(() => {
    const el = root.current!;
    const at = el.getBoundingClientRect();
    const found = [...el.querySelectorAll('[data-words]')].map((e) => {
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.left - at.left), y: Math.round(r.top - at.top), w: Math.round(r.width), h: Math.round(r.height) };
    });
    setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    setWords((old) => (JSON.stringify(old) === JSON.stringify(found) ? old : found));
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    const seen = new ResizeObserver(measure);
    seen.observe(root.current!);
    void document.fonts.ready.then(measure);
    return () => seen.disconnect();
  }, [measure]);

  const { w, h } = size;
  const lean = h * 0.13;
  // A decided match is the winner's colour from edge to edge.
  const x = percent === 100 ? w + lean + 12 : percent === 0 ? -lean - 12 : (w * percent) / 100;
  const xAt = (y: number) => lean - (2 * lean * y) / (h || 1);
  const stitches = Array.from({ length: Math.ceil(h / STITCH) }, (_, i) => {
    const y = i * STITCH + 5;
    const at = xAt(y);
    return `M${at - 10} ${y + 4}l8 -5M${at + 2} ${y - 1}l8 5`;
  }).join('');

  return (
    <section className="seam" ref={root} aria-label="Score" data-batting={batting}>
      <svg aria-hidden="true" width="100%" height="100%">
        <mask id="behind-words" maskUnits="userSpaceOnUse" x="0" y="0" width={w} height={h}>
          <rect width={w} height={h} fill="#fff" />
          {words.map((b, i) => <rect key={i} x={b.x - CLEAR} y={b.y - CLEAR} width={b.w + CLEAR * 2} height={b.h + CLEAR * 2} fill="#000" />)}
        </mask>
        <g className="slide" style={{ transform: `translateX(${x}px)` }}>
          <path className="near" d={`M-4000 0H${lean}L${-lean} ${h}H-4000Z`} />
        </g>
        <g mask="url(#behind-words)">
          <g className="slide" style={{ transform: `translateX(${x}px)` }}>
            <path className="stitches" d={`M${lean} 0L${-lean} ${h}${stitches}`} />
          </g>
        </g>
      </svg>
      <div className="side-batting">
        <h2><span data-words>{names[batting]}</span></h2>
        <p className="score">
          <span data-words><span className="sr-only">{inn.runs} for {inn.wickets}</span><span aria-hidden="true">{inn.runs}/{inn.wickets}</span></span>
          <small data-words>{card?.overs ?? '0.0'} overs</small>
        </p>
        <p className="situation"><span data-words>{situation}</span></p>
        <p className="chance"><span data-words><b>{percent}%</b> <span className="to-win">{state.done ? '' : 'to win'}</span></span></p>
      </div>
      <div className="side-fielding">
        <p className="name"><span data-words>{names[fielding].split(' ').at(-1)}{first && <> <b>{first.runs}/{first.wickets}</b></>}</span></p>
        <p className="chance"><span data-words><b>{100 - percent}%</b></span></p>
      </div>
    </section>
  );
}
