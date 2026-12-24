// The guard against invented stats: AI text is only shown if every number and every
// player in it can be found in the stored facts it was written from.

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const VALUE = new Map<string, number>([
  ...UNITS.map((w, i): [string, number] => [w, i]),
  ...TENS.map((w, i): [string, number] => [w, (i + 2) * 10]),
  ['hundred', 100], ['century', 100], ['ton', 100], ['thousand', 1000], ['dozen', 12],
  ['twice', 2], ['thrice', 3], ['double', 2], ['triple', 3], ['hat-trick', 3],
  ['fours', 4], ['sixes', 6], ['fifties', 50], ['centuries', 100],
]);
const WORDS = new RegExp(`\\b(?:(${TENS.join('|')})[- ](${UNITS.slice(1, 10).join('|')})|(${[...VALUE.keys()].join('|')}))\\b`, 'g');

/** Every number in a text, written in digits or in words. "one" is skipped: it is usually a pronoun. */
export function numbersIn(text: string): number[] {
  const t = text.toLowerCase();
  const found = [...t.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  for (const m of t.matchAll(WORDS)) {
    if (m[1]) found.push(VALUE.get(m[1])! + VALUE.get(m[2])!);
    // "fours" and "sixes" name the shot, so the count beside them is what matters.
    else if (!['one', 'fours', 'sixes'].includes(m[3])) found.push(VALUE.get(m[3])!);
  }
  return found;
}

/** What is wrong with a text, or null if everything in it is backed by the facts. */
export function problemWith(text: string, facts: string[], players: string[]): string | null {
  if (/[^\P{L}\p{Script=Latin}]|[^\P{Nd}0-9]/u.test(text)) return 'it is not written in English';
  const source = facts.join('\n');
  const known = new Set(numbersIn(source));
  const badNumber = numbersIn(text).find((n) => !known.has(n));
  if (badNumber !== undefined) return `the number ${badNumber} is not in the facts used`;
  const has = (t: string, part: string) => new RegExp(`\\b${part}\\b`, 'i').test(t);
  for (const player of players) {
    if (has(source, player)) continue;
    // First name or surname alone counts as naming the player.
    if (player.split(' ').some((part) => part.length > 2 && has(text, part) && !has(source, part))) {
      return `${player} is not in the facts used`;
    }
  }
  return null;
}
