import crypto from 'node:crypto';
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { str, adminOut, lockCheck, lockFail, lockClear } from '@/lib/store.js';

export const POST = route(async ({ req, ip }) => {
  const b = await readJson(req, 10e3);
  const email = str(b.email || b.id, 120).toLowerCase();
  const key = ip + '|' + email;
  lockCheck(key);
  const { rows } = await pool.query(
    'SELECT id, name, email, password, must_change AS "mustChange", role, active, created_at AS "createdAt" FROM admins WHERE email = $1 LIMIT 1',
    [email]
  );
  const a = rows[0];
  const ok = auth.checkPassword(String(b.password || ''), a ? a.password : 'x:x');
  if (!a || !ok) {
    lockFail(key);
    throw new HttpError(401, 'Incorrect admin ID or password.');
  }
  // Correct password, but an Owner has disabled this account. Only someone who knows the password sees this message.
  if (a.active === false) {
    throw new HttpError(401, 'This admin account has been disabled.');
  }
  lockClear(key);
  await pool.query('DELETE FROM sessions WHERE exp <= $1', [Date.now()]);
  const session = {
    id: crypto.randomBytes(12).toString('hex'),
    adminId: a.id,
    createdAt: Date.now(),
    exp: Date.now() + 8 * 3600e3
  };
  await pool.query(
    'INSERT INTO sessions (id, admin_id, created_at, exp) VALUES ($1, $2, $3, $4)',
    [session.id, session.adminId, session.createdAt, session.exp]
  );
  return {
    token: auth.makeToken({ sub: a.id, role: 'admin', sid: session.id }, 8 * 3600),
    admin: adminOut(a)
  };
});
