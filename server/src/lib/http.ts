import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { ZodError, type ZodType } from 'zod';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Login required') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Not allowed') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (code: string, message: string) => new HttpError(409, code, message);

/** Answers 429 with the time to wait, in a form both people and programs can read. */
export function refuseIfLimited(res: Response, waitMs: number, what: string): void {
  if (!waitMs) return;
  const seconds = Math.ceil(waitMs / 1000);
  res.set('Retry-After', String(seconds));
  const time = seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} minutes`;
  throw new HttpError(429, 'rate_limited', `${what}. Try again in ${time}`);
}

/** Parses a request body with a zod schema; a bad body becomes a 400 with field errors. */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const fields = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw badRequest('Invalid request body', fields);
  }
  return result.data;
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(notFound('No such endpoint'));

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'bad_request', message: 'Invalid request' });
    return;
  }
  // A valid token for an account that no longer exists
  if (err?.code === '23503' && /user_id/.test(err.constraint ?? '')) {
    res.status(401).json({ error: 'unauthorized', message: 'This account no longer exists' });
    return;
  }
  // Malformed JSON from express.json()
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'bad_request', message: 'Body is not valid JSON' });
    return;
  }
  console.error('[http] unhandled error:', err);
  res.status(500).json({ error: 'internal', message: 'Something went wrong' });
};
