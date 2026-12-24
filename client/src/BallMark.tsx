import type { Ball } from './api.js';
import { mark } from './match.js';

export function BallMark({ ball }: { ball: Ball }) {
  const m = mark(ball);
  return (
    <span className="mark" data-tone={m.tone}>
      <span aria-hidden="true">{m.text}</span>
      <span className="sr-only">{m.words}</span>
    </span>
  );
}
