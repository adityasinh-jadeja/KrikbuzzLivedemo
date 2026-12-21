import type { RequestHandler } from 'express';
import { forbidden, unauthorized } from '../lib/http.js';
import { bearerToken, verifyToken, type AuthUser, type Role } from './tokens.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

/** Attaches req.user when a valid bearer token is present; never rejects. */
export function optionalAuth(secret: string): RequestHandler {
  return (req, _res, next) => {
    const token = bearerToken(req.header('authorization'));
    if (token) req.user = verifyToken(token, secret) ?? undefined;
    next();
  };
}

/** Rejects with 401 unless a valid token is present, and with 403 unless the role is allowed. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (roles.length && !roles.includes(req.user.role)) return next(forbidden(`Requires role: ${roles.join(' or ')}`));
    next();
  };
}

export const requireAuth = requireRole();
