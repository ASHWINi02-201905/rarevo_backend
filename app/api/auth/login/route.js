
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { str, userOut, throttle } from '@/lib/store.js';

export const POST = route(async ({ req, ip }) => {
  const b = await readJson(req, 10e3);
  const email = str(b.email, 120).toLowerCase();

  throttle('u:' + ip);

  const result = await pool.query(
    `SELECT id, name, email, password, created_at
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email]
  );

  const row = result.rows[0];

  if (!row || !auth.checkPassword(
    String(b.password || ''),
    row.password
  )) {
    throw new HttpError(401, 'Email or password is incorrect.');
  }

  const user = {
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password,
    createdAt: Number(row.created_at)
  };

  return {
    token: auth.makeToken(
      { sub: user.id, role: 'user' },
      30 * 86400
    ),
    user: userOut(user)
  };
});
