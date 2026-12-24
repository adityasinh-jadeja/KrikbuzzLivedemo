import { useMemo, useState, type CSSProperties, type PointerEvent } from 'react';
import { worm, wormAt, type Derived, type MatchView, type WormPoint } from './match.js';

const short = (team: string) => team.split(' ').at(-1); // both names have to fit above the graph on a phone
const score = (p: WormPoint) => `${p.runs}/${p.wickets}`;
const oversAt = (at: number) => {
  const balls = Math.round(at * 6);
  const whole = Math.floor(balls / 6);
  return `${whole}${balls % 6 ? `.${balls % 6}` : ''} over${balls === 6 ? '' : 's'}`;
};

/** Round numbers up the side: at most four lines, with room above the highest total. */
function scale(max: number) {
  const step = [5, 10, 20, 40, 50, 100].find((s) => max / s <= 4) ?? 200;
  return { step, top: Math.ceil(max / step) * step };
}

/** Each side's total as the overs go by, with a dot where a wicket fell and the over being bowled lit up. */
export function Worm({ view, derived }: { view: MatchView; derived: Derived }) {
  const [picked, setPicked] = useState<number | null>(null);
  const { state, names } = derived;
  const overs = state.oversPerInnings;
  const { innings, battingTeam } = state.current;

  // The side batting first keeps its place when the chase begins.
  const lines = useMemo(() => {
    const first = innings === 1 ? battingTeam : battingTeam === 'A' ? 'B' : 'A';
    const second = first === 'A' ? 'B' : 'A';
    const sides = [{ innings: 1, team: first, name: short(names[first]) }, { innings: 2, team: second, name: short(names[second]) }];
    return sides.slice(0, innings).map((s) => ({ ...s, points: worm(view.balls, s.innings) }));
  }, [view.balls, innings, battingTeam, names.A, names.B]);

  const { step, top } = scale(Math.max(overs * 8, ...lines.flatMap((l) => l.points.map((p) => p.runs))));
  const x = (at: number) => `${(at / overs) * 100}%`;
  const y = (runs: number) => `${(runs / top) * 100}%`;
  const now = lines.at(-1)!.points.at(-1)!;
  const last = view.balls.at(-1);
  const bowling = state.done ? null : last?.innings === innings ? last.over : 1;
  const every = overs >= 10 ? 5 : 1;

  const at = picked === null ? null : picked === bowling ? now.at : picked;
  const reached = at === null ? [] : lines.filter((l) => l !== lines.at(-1) || at <= now.at);
  const point = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    setPicked(Math.min(overs, Math.max(1, Math.ceil(((e.clientX - box.left) / box.width) * overs))));
  };

  return (
    <figure className="worm">
      <figcaption>
        {at !== null && reached.length > 0 ? (
          <span>After {oversAt(at)}: {reached.map((l) => `${l.name} ${score(wormAt(l.points, at))}`).join(', ')}</span>
        ) : (
          <>
            {lines.map((l) => (
              <span className="key" data-team={l.team} key={l.innings}>
                {l.name}
                {innings === 2 && l.innings === 1 && !state.done && <span className="stage"> {score(wormAt(l.points, now.at))} by now</span>}
              </span>
            ))}
            <span className="key out">Wicket</span>
          </>
        )}
      </figcaption>
      <div className="plot" aria-hidden="true">
        <div className="field" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setPicked(null)}>
          {Array.from({ length: top / step }, (_, i) => (i + 1) * step).map((r) => (
            <div className="runs" key={r} style={{ bottom: y(r) }}><span>{r}</span></div>
          ))}
          {bowling && <div className="bowling-now" style={{ left: x(bowling - 1), width: x(1) }}><span>{bowling}</span></div>}
          {at !== null && <div className="cross" style={{ left: x(at) }} />}
          <svg viewBox={`0 0 ${overs} ${top}`} preserveAspectRatio="none">
            {lines.map((l) => (
              <polyline key={l.innings} data-team={l.team} points={l.points.map((p) => `${p.at},${top - p.runs}`).join(' ')} />
            ))}
          </svg>
          {lines.flatMap((l) => l.points.filter((p) => p.out).map((p) => (
            <i key={`${l.innings}-${p.wickets}`} data-team={l.team} style={{ left: x(p.at), bottom: y(p.runs) } as CSSProperties} />
          )))}
          {!state.done && !now.out && <i className="tip" data-team={battingTeam} style={{ left: x(now.at), bottom: y(now.runs) }} />}
          {Array.from({ length: Math.floor(overs / every) }, (_, i) => (i + 1) * every)
            .filter((n) => !bowling || every === 1 ? n !== bowling && n !== (bowling ?? 0) - 1 : Math.abs(n - bowling + 0.5) > 2)
            .map((n) => <span className="over-tick" key={n} style={{ left: x(n) }} data-end={n === overs || undefined}>{n}</span>)}
        </div>
        <span className="axis">Overs</span>
      </div>
      {/* In a box of its own: a table ignores the one-pixel height that hides it, and would stretch the panel. */}
      <div className="sr-only">
        <table>
          <caption>Total after each over</caption>
          <thead><tr><th>Over</th>{lines.map((l) => <th key={l.innings}>{l.name}</th>)}</tr></thead>
          <tbody>
            {Array.from({ length: overs }, (_, i) => i + 1)
              .filter((n) => lines.some((l) => l.points.at(-1)!.at > n - 1))
              .map((n) => (
                <tr key={n}>
                  <th scope="row">{n}</th>
                  {lines.map((l) => <td key={l.innings}>{l.points.at(-1)!.at > n - 1 ? score(wormAt(l.points, n)) : 'Not bowled'}</td>)}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
