import crypto from 'node:crypto';
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { str, userOut } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3);
  const name = str(b.name, 80);
  const email = str(b.email, 120).toLowerCase();
  const pw = String(b.password || '');
  if (!name) throw new HttpError(400, 'Name is required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  if (pw.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  const id = 'u' + crypto.randomUUID();
  const createdAt = Date.now();
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (id, name, email, password, created_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, created_at AS "createdAt"`,
      [id, name, email, auth.hashPassword(pw), createdAt]
    );
    const user = rows[0];
    return { token: auth.makeToken({ sub: user.id, role: 'user' }, 30 * 86400), user: userOut(user) };
  } catch (error) {
    if (error.code === '23505') throw new HttpError(409, 'This email already has an account. Sign in instead.');
    throw error;
  }
});
