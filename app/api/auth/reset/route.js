
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { takeReset } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3);
  const pw = String(b.password || '');

  if (pw.length < 6) {
    throw new HttpError(400, 'Password must be at least 6 characters');
  }

  const t = await takeReset('user', b.token);

  const result = await pool.query(
    `UPDATE users
     SET password = $1
     WHERE id = $2
     RETURNING id`,
    [auth.hashPassword(pw), t.id]
  );

  if (!result.rowCount) {
    throw new HttpError(
      400,
      'This reset link is invalid or has expired.'
    );
  }

  return {
    ok: true,
    message: 'Password updated. You can sign in now.'
  };
});
