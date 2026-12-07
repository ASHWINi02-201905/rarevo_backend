import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { adminSession } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const { session } = await adminSession(req);
  await pool.query('DELETE FROM sessions WHERE id = $1', [session.id]);
  return { ok: true };
});
