import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import cfg from '@/lib/config.js';
import { takeReset, lockClear } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3);
  const pw = String(b.password || '');
  if (pw.length < 8) throw new HttpError(400, 'New password must be at least 8 characters.');
  if (pw === cfg.DEFAULT_PW) throw new HttpError(400, 'Choose a different password.');
  const token = await takeReset('admin', b.token);
  const result = await pool.query(
    'UPDATE admins SET password = $1, must_change = false WHERE id = $2 AND active = TRUE RETURNING id',
    [auth.hashPassword(pw), token.id]
  );
  if (!result.rowCount) throw new HttpError(400, 'This reset link is invalid or has expired.');
  await pool.query('DELETE FROM sessions WHERE admin_id = $1', [token.id]);
  lockClear();
  return { ok: true, message: 'Password updated. Sign in with your new password.' };
});
