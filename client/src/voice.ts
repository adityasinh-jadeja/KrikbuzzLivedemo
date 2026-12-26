// Turns speech into a question with the browser's own speech recognition. The server only ever gets the text.

/** The part of SpeechRecognition used here. TypeScript has no types for it yet. */
export interface Recognizer {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type Maker = new () => Recognizer;

const MAX_LETTERS = 300; // the same limit as a typed question
const LONGEST_MS = 20_000;
const LET_GO_MS = 3_000; // some browsers never report the end after stop()

const NOTHING = 'We didn’t hear a question. Tap the microphone and try again.';
const UNAVAILABLE = 'This browser can’t turn speech into text right now. Type your question instead.';
const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked for this site. Allow it in your browser’s site settings, or type your question.',
  'audio-capture': 'No microphone was found. Connect one, or type your question.',
  'no-speech': NOTHING,
};

/** Missing in some browsers, such as Firefox. */
export const recognizer = (): Maker | undefined => {
  const w = window as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

function wordsOf(results: ArrayLike<ArrayLike<{ transcript: string }>>): string {
  let all = '';
  for (const r of Array.from(results)) {
    const part = r[0].transcript.trim();
    // Some phones send the whole sentence again each time instead of the next words.
    all = part.toLowerCase().startsWith(all.toLowerCase()) ? part : `${all} ${part}`;
  }
  return (all.charAt(0).toUpperCase() + all.slice(1)).slice(0, MAX_LETTERS).trim();
}

/** Listens for one question. `onDone` is called once, with the question, a problem to show, or neither if cancelled. */
export function listen(Recognition: Maker, { onText, onDone }: { onText: (text: string) => void; onDone: (question: string | null, problem: string | null) => void }) {
  const mic = new Recognition();
  let heard = '';
  let problem: string | null = null;
  let over = false;
  let letGo: ReturnType<typeof setTimeout> | undefined;

  const finish = (question: string | null, trouble: string | null) => {
    if (over) return;
    over = true;
    clearTimeout(longest);
    clearTimeout(letGo);
    onDone(question, trouble);
  };
  const settle = () => (problem ? finish(null, problem) : heard ? finish(heard, null) : finish(null, NOTHING));
  const stop = () => {
    if (over || letGo) return;
    letGo = setTimeout(() => {
      settle();
      mic.abort();
    }, LET_GO_MS);
    mic.stop();
  };
  const longest = setTimeout(stop, LONGEST_MS);

  mic.lang = 'en-IN'; // knows Indian names, and understands other accents too
  mic.interimResults = true;
  mic.continuous = false;
  mic.onresult = (e) => {
    if (over) return;
    heard = wordsOf(e.results);
    onText(heard);
  };
  mic.onerror = (e) => { problem = PROBLEMS[e.error] ?? UNAVAILABLE; };
  mic.onend = settle;
  try {
    mic.start();
  } catch {
    finish(null, UNAVAILABLE);
  }

  return {
    stop,
    cancel() {
      finish(null, null);
      mic.abort();
    },
  };
}
