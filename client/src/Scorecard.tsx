import { useState } from 'react';
import type { Player } from '../../server/src/cricket/engine.js';
import type { InningsCard } from '../../server/src/cricket/scorecard.js';
import type { InningsSummary } from './api.js';
import type { Derived } from './match.js';
import { Report } from './Report.js';

const PARTS = [['batting', 'Batting'], ['bowling', 'Bowling'], ['report', 'Report']] as const;
type Part = (typeof PARTS)[number][0];

export function Scorecard({ derived, report, offline }: { derived: Derived; report: InningsSummary | undefined; offline: boolean }) {
  const [part, setPart] = useState<Part>('batting');
  // Follows the current innings until the fan picks one.
  const [picked, setPicked] = useState<{ cycle: number; innings: number } | null>(null);
  const { cards, names, state } = derived;
  const innings = picked?.cycle === state.cycle ? picked.innings : cards.at(-1)?.innings;
  const card = cards.find((c) => c.innings === innings) ?? cards.at(-1);

  return (
    <section className="card" aria-labelledby="card-title">
      <h2 id="card-title">Scorecard</h2>
      {!card && <p className="empty">The scorecard starts with the first ball.</p>}
      {card && (
        <>
          <div className="innings" role="group" aria-label="Innings">
            {cards.map((c) => (
              <button
                key={c.innings}
                aria-pressed={c.innings === card.innings}
                onClick={() => setPicked({ cycle: state.cycle, innings: c.innings })}
              >
                {names[c.battingTeam]} <b>{c.runs}/{c.wickets}</b>
              </button>
            ))}
            {cards.length === 1 && <button disabled>{names[card.battingTeam === 'A' ? 'B' : 'A']}</button>}
          </div>
          <div className="segments" role="group" aria-label="Part of the scorecard">
            {PARTS.map(([id, label]) => <button key={id} aria-pressed={part === id} onClick={() => setPart(id)}>{label}</button>)}
          </div>
          {part === 'report' ? <Report summary={report} cycle={state.cycle} offline={offline} />
            : part === 'bowling' ? <Bowling card={card} />
            : <Batting card={card} team={names[card.battingTeam]} squad={state.squads[card.battingTeam]} />}
        </>
      )}
    </section>
  );
}

const HOW = { bowled: '', caught: 'c', lbw: 'lbw', runout: 'run out', stumped: 'st' };

function Batting({ card, team, squad }: { card: InningsCard; team: string; squad: Player[] }) {
  // Everyone has a row from the start, so a wicket fills a row in rather than moving the tables below.
  const yetToBat = squad.filter((p) => !card.batting.some((b) => b.playerId === p.id));
  const bowlerName = (id: number | null) => card.bowling.find((b) => b.playerId === id)?.name.split(' ').at(-1);
  const e = card.extras;
  const extras = [[e.wides, 'wd'], [e.noBalls, 'nb'], [e.byes, 'b'], [e.legByes, 'lb']]
    .filter(([n]) => n)
    .map(([n, label]) => `${n} ${label}`)
    .join(', ');
  return (
      <table className="lines batting">
        <caption className="sr-only">{team} batting</caption>
        <thead>
          <tr>
            <th scope="col">Batter</th>
            <th scope="col"><abbr title="Runs">R</abbr></th>
            <th scope="col"><abbr title="Balls faced">B</abbr></th>
            <th scope="col"><abbr title="Fours">4s</abbr></th>
            <th scope="col"><abbr title="Sixes">6s</abbr></th>
            <th scope="col"><abbr title="Strike rate">SR</abbr></th>
          </tr>
        </thead>
        <tbody>
          {card.batting.map((b) => (
            <tr key={b.playerId} data-out={b.out}>
              <th scope="row">
                {b.name}
                <span className="how">
                  {b.out && b.howOut ? HOW[b.howOut] + (b.bowlerId ? ` b ${bowlerName(b.bowlerId)}` : '') : 'not out'}
                </span>
              </th>
              <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(0)}</td>
            </tr>
          ))}
          {yetToBat.map((p) => (
            <tr key={p.id} className="waiting"><th scope="row">{p.name}<span className="how">yet to bat</span></th><td colSpan={5} /></tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th scope="row">Extras<span className="how">{extras || 'none'}</span></th><td><b>{e.total}</b></td><td colSpan={4} /></tr>
          <tr className="sum"><th scope="row">Total<span className="how">{card.overs} overs, {card.runRate.toFixed(2)} an over</span></th><td><b>{card.runs}/{card.wickets}</b></td><td colSpan={4} /></tr>
        </tfoot>
      </table>
  );
}

function Bowling({ card }: { card: InningsCard }) {
  return (
    <>
      <table className="lines">
        <caption className="sr-only">Bowling</caption>
        <thead>
          <tr>
            <th scope="col">Bowler</th>
            <th scope="col"><abbr title="Overs">O</abbr></th>
            <th scope="col"><abbr title="Runs conceded">R</abbr></th>
            <th scope="col"><abbr title="Wickets">W</abbr></th>
            <th scope="col"><abbr title="Runs per over">Econ</abbr></th>
          </tr>
        </thead>
        <tbody>
          {card.bowling.map((b) => (
            <tr key={b.playerId}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.economy.toFixed(2)}</td></tr>
          ))}
        </tbody>
      </table>

      {card.fallOfWickets.length > 0 && (
        <div className="falls">
          <h3>Fall of wickets</h3>
          <ol>{card.fallOfWickets.map((w) => <li key={w.wicket}><b>{w.runs}/{w.wicket}</b> {w.name} <span>{w.overs} ov</span></li>)}</ol>
        </div>
      )}
    </>
  );
}
