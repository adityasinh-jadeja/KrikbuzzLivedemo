import type { InningsSummary } from './api.js';

/** The latest innings report. It stays up after the next match has started. */
export function Report({ summary, cycle, offline }: { summary: InningsSummary | undefined; cycle: number; offline: boolean }) {
  if (!summary) return <p className="empty">{offline ? 'The report loads when you’re back online.' : 'The report is written when an innings ends.'}</p>;
  const innings = summary.innings === 1 ? 'first innings' : 'second innings';
  return (
    <section className="report" aria-labelledby="report-title">
      <h2 id="report-title">Report: {summary.cycle === cycle ? innings : `last match, ${innings}`}</h2>
      <p>{summary.summary}</p>
      <h3>Highlights</h3>
      <ul>{summary.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
      <p className="byline">{summary.source === 'ai' ? 'Written by AI and checked against the scorecard.' : 'Taken from the scorecard.'}</p>
    </section>
  );
}
