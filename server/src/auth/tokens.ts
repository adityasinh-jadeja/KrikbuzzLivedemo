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
const TOKEN_TTL = '7d';

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);
export const checkPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign({ email: user.email, name: user.name, role: user.role }, secret, {
    subject: user.id,
    expiresIn: TOKEN_TTL,
    algorithm: 'HS256',
  });
}

/** Returns the user in a valid token, or null for a missing, expired or forged one. */
export function verifyToken(token: string, secret: string): AuthUser | null {
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (!p.sub || (p.role !== 'fan' && p.role !== 'admin')) return null;
    return { id: p.sub, email: String(p.email), name: String(p.name), role: p.role };
  } catch {
    return null;
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}
