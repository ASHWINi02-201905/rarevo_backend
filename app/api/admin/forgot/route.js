import { route, readJson } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import cfg from '@/lib/config.js';
import { str, startReset, forgotThrottle, RESET_SENT } from '@/lib/store.js';

export const POST = route(async ({ req, ip }) => {
  forgotThrottle(ip);
  const b = await readJson(req, 10e3);
  const email = str(b.email, 120).toLowerCase();
  const { rows } = await pool.query(
    'SELECT id, name, email FROM admins WHERE email = $1 AND active = TRUE LIMIT 1',
    [email]
  );
  if (rows[0]) {
    try {
      await startReset('admin', rows[0], t => cfg.ADMIN_URL + '/#reset=' + t);
    } catch (e) {
      console.error('Reset email failed:', e.message);
    }
  }
  return RESET_SENT;
});
