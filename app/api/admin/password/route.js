import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import cfg from '@/lib/config.js';
import { adminSession } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const { admin, session } = await adminSession(req);
  const b = await readJson(req, 10e3);
  if (!auth.checkPassword(String(b.current || ''), admin.password)) {
    throw new HttpError(400, 'Current password is incorrect.');
  }
  const pw = String(b.password || '');
  if (pw.length < 8) throw new HttpError(400, 'New password must be at least 8 characters.');
  if (pw === cfg.DEFAULT_PW || pw === b.current) throw new HttpError(400, 'Choose a different password.');
  await pool.query('UPDATE admins SET password = $1, must_change = false WHERE id = $2', [auth.hashPassword(pw), admin.id]);
  await pool.query('DELETE FROM sessions WHERE admin_id = $1 AND id <> $2', [admin.id, session.id]);
  return { ok: true };
});
