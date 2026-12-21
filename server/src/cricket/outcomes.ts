import type { Delivery, WicketType } from './engine.js';

export type Rng = () => number; // returns [0, 1)

/** Small seeded RNG (mulberry32) so tests can replay a match exactly. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: Rng, table: readonly (readonly [T, number])[]): T {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [value, weight] of table) {
    r -= weight;
    if (r < 0) return value;
  }
  return table[table.length - 1][0];
}

type Outcome =
  | 'dot' | 'one' | 'two' | 'three' | 'four' | 'six'
  | 'wicket' | 'wide' | 'noball' | 'bye' | 'legbye';

// Weights roughly match T20 scoring: about 8 runs an over, a wicket every 3-4 overs.
const OUTCOMES: readonly (readonly [Outcome, number])[] = [
  ['dot', 33],
  ['one', 32],
  ['two', 8],
  ['three', 1],
  ['four', 11],
  ['six', 5],
  ['wicket', 4.5],
  ['wide', 3],
  ['noball', 1],
  ['bye', 1],
  ['legbye', 1.5],
];

const WICKETS: readonly (readonly [WicketType, number])[] = [
  ['caught', 50],
  ['bowled', 22],
  ['lbw', 15],
  ['runout', 9],
  ['stumped', 4],
];

const RUNS: Record<'dot' | 'one' | 'two' | 'three' | 'four' | 'six', number> = {
  dot: 0, one: 1, two: 2, three: 3, four: 4, six: 6,
};

export function randomDelivery(rng: Rng): Delivery {
  const outcome = pick(rng, OUTCOMES);
  switch (outcome) {
    case 'wicket': {
      const wicketType = pick(rng, WICKETS);
      const dismissed = wicketType === 'runout' && rng() < 0.4 ? 'nonStriker' : 'striker';
      return { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType, dismissed };
    }
    case 'wide':
      return { runsBat: 0, extrasType: 'wide', extrasRuns: rng() < 0.1 ? 5 : 1, wicketType: null };
    case 'noball':
      return { runsBat: pick(rng, [[0, 4], [1, 3], [4, 2], [6, 1]] as const), extrasType: 'noball', extrasRuns: 1, wicketType: null };
    case 'bye':
      return { runsBat: 0, extrasType: 'bye', extrasRuns: rng() < 0.2 ? 4 : 1, wicketType: null };
    case 'legbye':
      return { runsBat: 0, extrasType: 'legbye', extrasRuns: rng() < 0.15 ? 4 : 1, wicketType: null };
    default:
      return { runsBat: RUNS[outcome], extrasType: null, extrasRuns: 0, wicketType: null };
  }
}
