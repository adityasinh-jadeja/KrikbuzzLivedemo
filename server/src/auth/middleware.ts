import type { RequestHandler } from 'express';
import { forbidden, unauthorized } from '../lib/http.js';
import type { Db } from '../db/pool.js';
import { bearerToken, passwordStamp, verifyToken, type AuthUser, type Role } from './tokens.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

/** Attaches req.user when a valid bearer token is present; never rejects. */
export function optionalAuth(db: Db, secret: string): RequestHandler {
  return async (req, _res, next) => {
    const token = bearerToken(req.header('authorization'));
    const claim = token ? verifyToken(token, secret) : null;
    // Admins are few and can do harm, so each of their requests is checked against the database.
    if (claim && (claim.user.role !== 'admin' || (await stillAdmin(db, claim.user.id, claim.stamp, secret)))) req.user = claim.user;
    next();
  };
}

async function stillAdmin(db: Db, id: string, stamp: unknown, secret: string): Promise<boolean> {
  const { rows } = await db.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1 AND role = 'admin'`, [id]);
  return !!rows.length && stamp === passwordStamp(rows[0].password_hash, secret);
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
