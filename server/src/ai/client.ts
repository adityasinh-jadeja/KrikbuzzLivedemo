import { SlidingWindow } from '../lib/rate-limit.js';

export type Lane = 'ask' | 'moderate' | 'commentary' | 'summary';

export interface AiRequest {
  lane: Lane;
  system: string;
  prompt: string;
  schema: object; // JSON schema of the reply
  temperature?: number;
  timeoutMs: number; // for the whole call, including the second try
}

/** Anything that can answer a prompt with JSON. Tests pass a fake. */
export interface Llm {
  json(req: AiRequest): Promise<unknown>;
}

export class AiUnavailable extends Error {}

const ASK_MODEL = 'gemini-3.5-flash-lite';
const COMMENTARY_MODEL = 'gemini-3.1-flash-lite';
const MINUTE = 60_000;
const DAY = 86_400_000;

// Free quotas are counted per model, so commentary stays off the model that Ask and moderation use first and can never use up
// what "Ask the match" and moderation need. The caps keep each job inside its share.
const LANES: Record<Lane, { models: string[]; perMinute: number; perDay: number }> = {
  ask: { models: [ASK_MODEL, COMMENTARY_MODEL], perMinute: 14, perDay: 300 },
  moderate: { models: [ASK_MODEL, COMMENTARY_MODEL], perMinute: 6, perDay: 150 },
  commentary: { models: [COMMENTARY_MODEL], perMinute: 8, perDay: 420 },
  summary: { models: [COMMENTARY_MODEL, ASK_MODEL], perMinute: 2, perDay: 40 },
};

/** Gemini over plain HTTPS. Throws AiUnavailable whenever the caller should use its fallback. */
export class Gemini implements Llm {
  private minute = new Map<Lane, SlidingWindow>();
  private day = new Map<Lane, SlidingWindow>();
  private restingUntil = new Map<string, number>(); // models that said "no more for now"

  constructor(
    private apiKey: string,
    private fetcher: typeof fetch = fetch,
  ) {
    for (const [lane, l] of Object.entries(LANES) as [Lane, (typeof LANES)[Lane]][]) {
      this.minute.set(lane, new SlidingWindow(l.perMinute, MINUTE));
      this.day.set(lane, new SlidingWindow(l.perDay, DAY));
    }
  }

  async json(req: AiRequest): Promise<unknown> {
    const ready = LANES[req.lane].models.filter((m) => (this.restingUntil.get(m) ?? 0) <= Date.now());
    if (!ready.length) throw new AiUnavailable('every model is resting');
    if (this.minute.get(req.lane)!.hit('all') || this.day.get(req.lane)!.hit('all')) {
      throw new AiUnavailable(`${req.lane} has used its share`);
    }
    // Now and then a request hangs while the next one answers in a second, so each try gets half the time.
    let last: unknown;
    for (const model of [ready[0], ready[1] ?? ready[0]]) {
      if ((this.restingUntil.get(model) ?? 0) > Date.now()) continue;
      try {
        return await this.call(model, req, AbortSignal.timeout(req.timeoutMs / 2));
      } catch (err) {
        last = err;
      }
    }
    throw new AiUnavailable(last instanceof Error ? last.message : String(last));
  }

  private async call(model: string, req: AiRequest, signal: AbortSignal): Promise<unknown> {
    const res = await this.fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: req.schema,
          temperature: req.temperature ?? 0,
          thinkingConfig: { thinkingLevel: 'minimal' },
        },
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      if (res.status === 429 || res.status === 404) {
        const wait = res.status === 404 || /PerDay/i.test(body) ? 60 : Number(/"retryDelay":\s*"(\d+)/.exec(body)?.[1] ?? 60) / 60;
        this.restingUntil.set(model, Date.now() + Math.max(wait, 0.1) * MINUTE);
      }
      throw new Error(`${model} answered ${res.status}`);
    }
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const text = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    return JSON.parse(text);
  }
}
