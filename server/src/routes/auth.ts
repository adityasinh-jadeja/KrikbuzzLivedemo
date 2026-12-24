import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db/pool.js';
import { requireAuth } from '../auth/middleware.js';
import { checkPassword, hashPassword, signToken, type AuthUser } from '../auth/tokens.js';
import { nameProblem } from '../fans/names.js';
import { badRequest, conflict, HttpError, parseBody, refuseIfLimited } from '../lib/http.js';
import { RateLimit, type SharedStore } from '../lib/rate-limit.js';
import { visitorKey } from '../lib/visitor.js';

const signupSchema = z.object({
  email: z.email().max(200).transform((e) => e.toLowerCase().trim()),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  name: z.string().trim().min(1, 'Name is required').max(50),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1).max(200),
  password: z.string().min(1).max(200),
});

const QUARTER_HOUR = 15 * 60_000;

type UserRow = { id: string; email: string; name: string; role: 'fan' | 'admin'; password_hash: string };

const publicUser = (u: Omit<UserRow, 'password_hash'>): AuthUser => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function authRoutes(db: Db, jwtSecret: string, store: SharedStore | null = null): Router {
  const r = Router();
  // Counted per visitor, so nobody can lock another person out. Generous, because an office or college shares one address.
  const signups = new RateLimit('signup', 40, 60 * 60_000, store);
  const logins = new RateLimit('login', 100, QUARTER_HOUR, store);
  const guesses = new RateLimit('guess', 10, QUARTER_HOUR, store); // wrong passwords for one account

  r.post('/signup', async (req, res) => {
    const body = parseBody(signupSchema, req.body);
    const problem = await nameProblem(body.name);
    if (problem) throw badRequest('Invalid request body', [{ field: 'name', message: problem }]);
    refuseIfLimited(res, await signups.hit(visitorKey(req)), 'Too many accounts were created from this connection');
    const hash = await hashPassword(body.password);
    try {
      // Role is always 'fan' here: admins are only created by the server's seed.
      const { rows } = await db.query<UserRow>(
        `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role, password_hash`,
        [body.email, hash, body.name],
      );
      const user = publicUser(rows[0]);
      res.status(201).json({ token: signToken(user, jwtSecret, rows[0].password_hash), user });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw conflict('email_taken', 'An account with this email already exists');
      throw err;
    }
  });

  r.post('/login', async (req, res) => {
    const body = parseBody(loginSchema, req.body);
    const visitor = visitorKey(req);
    const guess = `${visitor} ${body.email}`;
    // Counted before the check, so sending many guesses at once doesn't get past the limit.
    refuseIfLimited(res, (await guesses.hit(guess)) || (await logins.hit(visitor)), 'Too many login attempts');
    const { rows } = await db.query<UserRow>(
      'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
      [body.email],
    );
    const row = rows[0];
    // Same message for unknown email and wrong password, so emails can't be probed.
    if (!row || !(await checkPassword(body.password, row.password_hash))) {
      throw new HttpError(401, 'invalid_credentials', 'Email or password is wrong');
    }
    guesses.clear(guess);
    const user = publicUser(row);
    res.json({ token: signToken(user, jwtSecret, row.password_hash), user });
  });

  r.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  return r;
}
