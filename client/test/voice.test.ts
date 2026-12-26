import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listen, type Recognizer } from '../src/voice.js';

class Fake implements Recognizer {
  static last: Fake;
  lang = ''; interimResults = false; continuous = true;
  onresult: Recognizer['onresult'] = null;
  onerror: Recognizer['onerror'] = null;
  onend: Recognizer['onend'] = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() { Fake.last = this; }
  says(...parts: string[]) { this.onresult!({ results: parts.map((transcript) => [{ transcript }]) }); }
}
const run = (Maker: new () => Recognizer = Fake) => {
  const onText = vi.fn(), onDone = vi.fn();
  return { onText, onDone, ears: listen(Maker, { onText, onDone }), mic: Fake.last };
};

describe('asking by voice', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows the words as they come and hands over the question once, when the fan stops talking', () => {
    const { onText, onDone, mic } = run();
    expect(mic).toMatchObject({ lang: 'en-IN', interimResults: true, continuous: false });
    mic.says('who is');
    mic.says('who is the top', ' scorer');
    expect(onText.mock.calls).toEqual([['Who is'], ['Who is the top scorer']]);
    expect(onDone).not.toHaveBeenCalled();
    mic.onend!();
    mic.onend!();
    expect(onDone.mock.calls).toEqual([['Who is the top scorer', null]]);
  });

  it('does not repeat words when a phone sends the whole sentence again each time', () => {
    const { onText, mic } = run();
    mic.says('who', 'who is', 'who is batting');
    expect(onText).toHaveBeenLastCalledWith('Who is batting');
  });

  it('keeps to the length the server accepts', () => {
    const { onText, mic } = run();
    mic.says('six '.repeat(200));
    expect(onText.mock.lastCall![0].length).toBeLessThanOrEqual(300);
  });

  it.each([
    ['not-allowed', /microphone is blocked/i],
    ['audio-capture', /no microphone/i],
    ['no-speech', /didn’t hear/i],
    ['network', /type your question/i],
    ['service-not-allowed', /type your question/i],
    ['anything-else', /type your question/i],
  ])('says what to do after %s, and never sends half a question', (error, words) => {
    const { onDone, mic } = run();
    mic.says('who is');
    mic.onerror!({ error });
    mic.onend!();
    expect(onDone.mock.calls).toEqual([[null, expect.stringMatching(words)]]);
  });

  it('says so when it ends without a word', () => {
    const { onDone, mic } = run();
    mic.onend!();
    expect(onDone).toHaveBeenCalledWith(null, expect.stringMatching(/didn’t hear/i));
  });

  it('sends what it heard when the fan taps stop, even if the browser never says it ended', () => {
    const { onDone, ears, mic } = run();
    mic.says('last wicket');
    ears.stop();
    expect(mic.stop).toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(onDone.mock.calls).toEqual([['Last wicket', null]]);
    expect(mic.abort).toHaveBeenCalled(); // the microphone is let go
  });

  it('never listens for longer than 20 seconds', () => {
    const { mic } = run();
    vi.advanceTimersByTime(20_000);
    expect(mic.stop).toHaveBeenCalled();
  });

  it('sends nothing and says nothing when cancelled', () => {
    const { onText, onDone, ears, mic } = run();
    mic.says('who');
    ears.cancel();
    expect(mic.abort).toHaveBeenCalled();
    mic.says('who is');
    mic.onend!();
    vi.advanceTimersByTime(60_000);
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls).toEqual([[null, null]]);
  });

  it('copes with a browser that refuses to start', () => {
    class Refuses extends Fake { start = vi.fn(() => { throw new Error('InvalidStateError'); }); }
    expect(run(Refuses).onDone.mock.calls).toEqual([[null, expect.stringMatching(/type your question/i)]]);
  });
});
