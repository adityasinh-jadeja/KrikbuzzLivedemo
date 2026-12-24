import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

export type Role = 'fan' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

const BCRYPT_ROUNDS = 10;
const TOKEN_TTL = { fan: '7d', admin: '12h' } as const;

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);
export const checkPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

/** Changes whenever the password does. */
export const passwordStamp = (passwordHash: string, secret: string) => createHmac('sha256', secret).update(passwordHash).digest('base64url').slice(0, 22);

/** Admin tokens also carry a stamp of the password, so changing it ends every admin login. */
export function signToken(user: AuthUser, secret: string, passwordHash: string): string {
  const stamp = user.role === 'admin' ? { stamp: passwordStamp(passwordHash, secret) } : {};
  return jwt.sign({ email: user.email, name: user.name, role: user.role, ...stamp }, secret, {
    subject: user.id,
    expiresIn: TOKEN_TTL[user.role],
    algorithm: 'HS256',
  });
}

/** Returns what a valid token says, or null for an expired or forged one. An admin's stamp must still be checked. */
export function verifyToken(token: string, secret: string): { user: AuthUser; stamp?: unknown } | null {
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (!p.sub || (p.role !== 'fan' && p.role !== 'admin')) return null;
    return { user: { id: p.sub, email: String(p.email), name: String(p.name), role: p.role }, stamp: p.stamp };
  } catch {
    return null;
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}
