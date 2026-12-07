
import { route, readJson } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import cfg from '@/lib/config.js';
import {
  str,
  startReset,
  forgotThrottle,
  RESET_SENT
} from '@/lib/store.js';

export const POST = route(async ({ req, ip }) => {
  forgotThrottle(ip);

  const b = await readJson(req, 10e3);
  const email = str(b.email, 120).toLowerCase();

  const result = await pool.query(
    `SELECT id, name, email
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email]
  );

  const u = result.rows[0];

  if (u) {
    try {
      await startReset('user', u, t =>
        cfg.PUBLIC_URL + '/#reset/' + t
      );
    } catch (e) {
      console.error('Reset email failed:', e.message);
    }
  }

  return RESET_SENT;
});
