import { describe, expect, it } from 'vitest';
import type { MatchDetail } from '../src/api.js';
import { derive, reduce } from '../src/match.js';
import { fromWhen, load, save } from '../src/saved.js';
import { detail, play } from './play.js';

const AT = new Date(2026, 11, 26, 21, 41).getTime();
const box = (start: Record<string, string> = {}) => {
  const data = { ...start };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; }, removeItem: (k: string) => { delete data[k]; } };
};
const view = (n: number, d: MatchDetail = detail) =>
  reduce(reduce(null, { type: 'load', detail: d }), { type: 'balls', balls: play(1, 1).balls.slice(0, n) })!;

describe('the match kept for when there is no signal', () => {
  it('comes back with the same score, scorecard and time', () => {
    const store = box();
    save(store, view(20), AT);
    const back = load(store, 'demo')!;
    expect(back.at).toBe(AT);
    expect(derive(back.view)).toEqual(derive(view(20)));
  });

  it('never keeps a score that is still filling in', () => {
    const store = box();
    save(store, view(5, { ...detail, lastSeq: 10 }), AT);
    expect(load(store, 'demo')).toBeNull();
  });

  it('ignores another match, and throws away a copy it cannot read', () => {
    const store = box();
    save(store, view(20), AT);
    expect(load(store, 'other')).toBeNull();
    const [key] = Object.keys(store.data);
    for (const broken of ['{', 'null', '{}', store.data[key].replace('"squads"', '"x"'), store.data[key].replace('"balls":[', '"balls":[{},')]) {
      const bad = box({ [key]: broken });
      expect(load(bad, 'demo'), broken.slice(0, 20)).toBeNull();
      expect(bad.data).toEqual({});
    }
  });

  it('carries on when the browser refuses to store anything', () => {
    const full = { ...box(), setItem: () => { throw new Error('QuotaExceededError'); }, getItem: () => { throw new Error('SecurityError'); } };
    expect(() => save(full, view(20), AT)).not.toThrow();
    expect(load(full, 'demo')).toBeNull();
  });

  it('says the time today, and the day for an older score', () => {
    expect(fromWhen(AT, AT + 60_000)).toMatch(/^9:41\sPM$/);
    expect(fromWhen(AT, AT + 86_400_000)).toBe('26 Dec');
  });
});
