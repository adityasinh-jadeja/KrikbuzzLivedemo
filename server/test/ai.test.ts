import { describe, expect, it, vi } from 'vitest';
import { AskService, REFUSAL } from '../src/ai/ask.js';
import { numbersIn, problemWith } from '../src/ai/check.js';
import { AiUnavailable, Gemini, type AiRequest, type Llm } from '../src/ai/client.js';
import { AiPace, ballFacts, commentaryLines, lineProblem, plainLine } from '../src/ai/commentary.js';
import { buildFacts } from '../src/ai/facts.js';
import type { Delivery } from '../src/cricket/engine.js';
import { seededRng } from '../src/cricket/outcomes.js';
import { aiModerator } from '../src/fans/moderation.js';
import { playMatch } from './ai-match.js';

const dot: Delivery = { runsBat: 0, extrasType: null, extrasRuns: 0, wicketType: null };
const runs = (n: number): Delivery => ({ ...dot, runsBat: n });
const out: Delivery = { ...dot, wicketType: 'bowled' };
const names = (m: ReturnType<typeof playMatch>) => [...m.players.values()].map((p) => p.name);

/** An AI that says exactly what it is told to, in order. */
const scripted = (...replies: unknown[]) => {
  const seen: AiRequest[] = [];
  const llm: Llm = { json: async (r) => { seen.push(r); const x = replies.shift(); if (x instanceof Error) throw x; return x; } };
  return { llm, seen };
};
const down: Llm = { json: async () => { throw new AiUnavailable('down'); } };

describe('the pace of AI commentary', () => {
  const MIN = 60_000;
  /** Ticks through a day second by second and returns the minute of every AI request. */
  const day = (arrivals: number[]) => {
    const pace = new AiPace(8_000);
    const used: number[] = [];
    for (let t = 0; t < 24 * 60 * MIN; t += 1000) {
      if (arrivals.includes(t / MIN)) pace.arrived(t);
      if (pace.due(t)) { pace.spend(t); used.push(t / MIN); }
    }
    return used;
  };
  const between = (used: number[], from: number, to: number) => used.filter((m) => m >= from && m < to).length;

  it('lets one forgotten tab run all day without using up the daily quota', () => {
    const used = day([0]);
    expect(between(used, 0, 10)).toBeGreaterThan(50); // full speed for someone who just came
    expect(used.length).toBeLessThan(420);
    expect(between(used, 23 * 60, 24 * 60)).toBeGreaterThan(0);
  });

  it('speeds up again for a fan who arrives late in that day', () => {
    const used = day([0, 20 * 60]);
    expect(between(used, 20 * 60, 20 * 60 + 5)).toBeGreaterThan(3);
    expect(used.length).toBeLessThan(420);
  });

  it('never keeps a plain line waiting for the slower AI', () => {
    const pace = new AiPace(8_000);
    pace.arrived(0);
    expect(pace.lineGap(60 * MIN)).toBe(8_000);
    for (let i = 0; i < 400; i++) pace.spend(0);
    expect(pace.lineGap(0)).toBeLessThanOrEqual(30_000);
  });
});

describe('the number check', () => {
  it('reads numbers in digits and in words', () => {
    expect(numbersIn('45 off 30, 132/4 in 17.3 overs')).toEqual([45, 30, 132, 4, 17.3]);
    expect(numbersIn('the one who made forty-five and a century')).toEqual([45, 100]);
  });

  it('accepts only numbers and players found in the facts used', () => {
    const m = playMatch(1);
    const facts = ['Arjun Rao scored 45 runs off 30 balls.'];
    const check = (t: string) => problemWith(t, facts, names(m));
    expect(check('Rao made 45 off 30.')).toBeNull();
    expect(check('Rao made 46.')).toMatch(/46/);
    expect(check('Rao made fifty.')).toMatch(/50/);
    expect(check('Shetty made 45.')).toMatch(/Vikram Shetty/);
    expect(check('राव ने ४५ रन बनाए')).toMatch(/English/);
  });
});

describe('match facts', () => {
  // Rao 4, 1; Shetty 6, out; Malhotra 2; wide
  const m = playMatch([runs(4), runs(1), runs(6), out, runs(2), { ...dot, extrasType: 'wide', extrasRuns: 1 }], 2);
  const fact = (key: string) => buildFacts(m).find((f) => f.key === key)!.text;

  it('are right to the ball', () => {
    expect(fact('score')).toBe('Bengaluru Blasters are batting now and are 14/1 after 0.5 overs in innings 1.');
    expect(fact('topScorer')).toBe('Top scorer of the match: Vikram Shetty with 6 runs off 2 balls.');
    expect(fact('lastWicket')).toContain('Vikram Shetty bowled, in over 1');
    expect(fact('bestStand')).toContain('11 runs by Vikram Shetty and Arjun Rao for wicket 1');
    expect(fact('result')).toContain('no winner yet');
  });

  it('name every player who shares the lead', () => {
    const tied = buildFacts(playMatch([runs(1), runs(1)], 2)).find((f) => f.key === 'topScorer')!.text;
    expect(tied).toContain('Arjun Rao with 1 run off 1 ball and Vikram Shetty with 1 run off 1 ball');
  });

  it('rank bowlers, batters and overs, so the AI does not have to', () => {
    const match = playMatch(170);
    const all = buildFacts(match).map((f) => f.text).join('\n');
    const conceded = new Map<number, number>();
    for (const b of match.balls) {
      const charged = b.extrasType === 'bye' || b.extrasType === 'legbye' ? 0 : b.runsBat + b.extrasRuns;
      conceded.set(b.bowlerId, (conceded.get(b.bowlerId) ?? 0) + charged);
    }
    const [id, most] = [...conceded].sort((a, b) => b[1] - a[1])[0];
    expect(all).toContain(`most expensive figures): ${match.players.get(id)!.name} with ${most} runs`);
    expect(all).toMatch(/best \(lowest\) economy .+worst \(highest\) economy/);
    expect(all).toMatch(/Highest strike rate/);
    expect(all).toMatch(/fewest runs \d+, in over/);
  });

  it('exist at every point of a match', () => {
    for (let n = 0; n <= 80; n++) {
      for (const f of buildFacts(playMatch(n, 5, seededRng(n)))) expect(f.text).not.toMatch(/undefined|NaN|Infinity|null/);
    }
  });
});

describe('Ask the match', () => {
  const m = playMatch([runs(4), runs(1), runs(6)], 2);
  const id = (key: string) => buildFacts(m).findIndex((f) => f.key === key) + 1;
  const top = buildFacts(m).find((f) => f.key === 'topScorer')!.text;

  it('passes on an answer backed by the facts it cites', async () => {
    const { llm } = scripted({ answerable: true, facts: [id('topScorer')], answer: 'Vikram Shetty, with 6 runs.' });
    expect(await new AskService(llm).ask('who is the top scorer?', m)).toEqual({ answer: 'Vikram Shetty, with 6 runs.', source: 'ai', facts: [top] });
  });

  it('sends back an invented number, and accepts the corrected answer', async () => {
    const { llm, seen } = scripted(
      { answerable: true, facts: [id('topScorer')], answer: 'Vikram Shetty, with 87 runs.' },
      { answerable: true, facts: [id('topScorer')], answer: 'Vikram Shetty, with 6 runs.' },
    );
    expect((await new AskService(llm).ask('who is the top scorer?', m)).answer).toBe('Vikram Shetty, with 6 runs.');
    expect(seen[1].prompt).toContain('the number 87 is not in the facts used');
  });

  it('never shows an invented number, even if the AI insists', async () => {
    const lie = { answerable: true, facts: [id('topScorer')], answer: 'Vikram Shetty, with 87 runs.' };
    expect(await new AskService(scripted(lie, lie).llm).ask('top scorer?', m)).toMatchObject({ answer: top, source: 'scorecard' });
    const uncited = { answerable: true, facts: [999], answer: 'Vikram Shetty, with 6 runs.' };
    expect((await new AskService(scripted(uncited, uncited).llm).ask('top scorer?', m)).answer).toBe(REFUSAL);
  });

  it('uses its own words to refuse', async () => {
    const { llm } = scripted({ answerable: false, facts: [], answer: 'His career average is 52.' });
    expect(await new AskService(llm).ask('career average?', m)).toEqual({ answer: REFUSAL, source: 'refused', facts: [] });
  });

  it('still answers plain questions when the AI is down, and only those', async () => {
    const ask = new AskService(down);
    expect(await ask.ask('Who is the top scorer?', m)).toMatchObject({ answer: top, source: 'scorecard' });
    expect((await ask.ask("What's the score?", m)).answer).toContain('11/0');
    expect((await ask.ask('who is the top scorer in IPL history?', m)).source).toBe('unavailable');
  });
});

describe('commentary', () => {
  const m = playMatch([runs(4), dot, runs(6)], 2);
  const facts = (seq: number) => ballFacts(m, seq)!;

  it('sees the match only up to its own ball', () => {
    expect(facts(500).text).toContain('Arjun Rao has 4 off 1 balls');
    expect(facts(502).text).toContain('Arjun Rao has 10 off 3 balls');
  });

  it('refuses lines that go beyond the ball data', () => {
    const check = (t: string, seq = 500) => lineProblem(t, facts(seq), names(m));
    expect(check('Arjun Rao finds the boundary for 4.')).toBeNull();
    expect(check('Arjun Rao drives through the covers for 4.')).not.toBeNull();
    expect(check('Arjun Rao moves to 40.')).not.toBeNull();
    expect(check('A boundary for Arjun Rao.', 501)).toBe('not a boundary');
    expect(check('A huge six from Arjun Rao!')).toBe('not a six');
  });

  it('keeps good lines and drops bad ones from the same reply', async () => {
    const { llm } = scripted({ lines: [{ seq: 500, text: 'Rao gets 4.' }, { seq: 501, text: 'Rao is on 99.' }, { seq: 7, text: 'Hello' }] });
    const { good, rejected } = await commentaryLines(llm, [facts(500), facts(501)], m);
    expect([...good]).toEqual([[500, 'Rao gets 4.']]);
    expect(rejected).toHaveLength(1);
  });

  it('has plain lines that pass the same check, for every ball of 5 matches', () => {
    for (let s = 1; s <= 5; s++) {
      const match = playMatch(300, 10, seededRng(s));
      for (const b of match.balls) {
        const f = ballFacts(match, b.seq)!;
        const line = plainLine(match, f);
        expect([line, lineProblem(line, f, names(match))]).toEqual([line, null]);
      }
    }
  });
});

describe('AI moderation', () => {
  it('asks the AI only when the word filter has no objection', async () => {
    const { llm, seen } = scripted({ category: 'insult' }, { category: 'ok' });
    const check = aiModerator(llm);
    expect((await check('fuck off')).ok).toBe(false);
    expect((await check('🔥 4!!')).ok).toBe(true);
    expect(seen).toHaveLength(0);
    expect((await check('you are a pathetic loser')).ok).toBe(false);
    expect((await check('great over')).ok).toBe(true);
  });

  it('falls back to the word filter when the AI is down', async () => {
    expect((await aiModerator(down)('great over')).ok).toBe(true);
  });
});

describe('Gemini client', () => {
  const req = (lane: AiRequest['lane']): AiRequest => ({ lane, system: '', prompt: '', schema: {}, timeoutMs: 1000 });
  const good = () => Response.json({ candidates: [{ content: { parts: [{ text: 'hm', thought: true }, { text: '{"a":1}' }] } }] });

  it('moves to the second model on a quota error and leaves the first alone', async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: unknown) => {
      urls.push(/models\/(.+):/.exec(String(url))![1]);
      return urls.length === 1 ? new Response('{"quotaId":"PerDay"}', { status: 429 }) : good();
    });
    const ai = new Gemini('k', fetcher as unknown as typeof fetch);
    expect(await ai.json(req('ask'))).toEqual({ a: 1 });
    await ai.json(req('ask'));
    expect(urls).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
  });

  it('tries again when a request hangs', async () => {
    const fetcher = vi.fn((_url: unknown, init: RequestInit) => (fetcher.mock.calls.length > 1
      ? Promise.resolve(good())
      : new Promise<Response>((_, fail) => init.signal!.addEventListener('abort', () => fail(new Error('timeout'))))));
    const ai = new Gemini('k', fetcher as unknown as typeof fetch);
    expect(await ai.json({ ...req('commentary'), timeoutMs: 100 })).toEqual({ a: 1 });
  });

  it('stops at its own share without calling Google', async () => {
    const fetcher = vi.fn(async () => good());
    const ai = new Gemini('k', fetcher as unknown as typeof fetch);
    await ai.json(req('summary'));
    await ai.json(req('summary'));
    await expect(ai.json(req('summary'))).rejects.toThrow(AiUnavailable);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
