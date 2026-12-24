import type { RequestHandler } from 'express';

/** Tells browsers to run only our own code, never to show the site inside another one, and to stay on HTTPS. */
export const securityHeaders: RequestHandler = (req, res, next) => {
  const host = req.header('host') ?? '';
  // Older Safari doesn't count wss:// as the same site, so the live feed is named as well.
  const feed = /^[\w.-]+(:\d+)?$/.test(host) ? ` ws://${host} wss://${host}` : '';
  res.set({
    'Content-Security-Policy': [
      "default-src 'self'", `connect-src 'self'${feed}`, "img-src 'self' data:", "style-src 'self' 'unsafe-inline'",
      "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
};
