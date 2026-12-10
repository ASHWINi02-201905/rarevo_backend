import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';
import { releaseOrder } from '@/lib/orders.js';

// Customer closed the payment window or the payment failed: give the held stock back.
export const POST = route(async ({ req }) => {
  // Guests may order. A request that carries a token must still be a valid signed-in user.
  const user = req.headers.get('authorization') ? await requireUser(req) : null;
  const b = await readJson(req, 5e3);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const f = await client.query('SELECT * FROM orders WHERE id=$1 AND user_id IS NOT DISTINCT FROM $2 FOR UPDATE', [String(b.orderId || ''), user ? user.id : null]);
    const o = f.rows[0];
    if (!o) throw new HttpError(404, 'Order not found');
    await releaseOrder(client, { id: o.id, status: o.status, items: o.items, promo: o.promo }, 'failed');
    await client.query('COMMIT');
    return { ok: true };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
