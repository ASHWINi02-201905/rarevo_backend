import { route, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';
import { restock } from '@/lib/orders.js';
import { redeemPromo } from '@/lib/promos.js';
export const dynamic = 'force-dynamic';

// A signed-in customer cancels their own order, only while it has not been packed or shipped.
export const POST = route(async ({ req, params }) => {
  const u = await requireUser(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE', [params.id, u.id]);
    const o = found.rows[0];
    if (!o) throw new HttpError(404, 'Order not found');
    if (!['pending_payment', 'placed'].includes(o.status)) {
      throw new HttpError(409, o.status === 'cancelled'
        ? 'This order is already cancelled.'
        : 'This order is already being processed. Please chat with us to cancel it.');
    }
    await restock(client, Array.isArray(o.items) ? o.items : []);
    if (o.promo) await redeemPromo(client, o.promo, -1);   // a cancelled order does not use up the code
    // Money already received must be refunded; the store owner sees "refund due" in the admin panel.
    const pay = o.payment_status === 'paid' ? 'refund_due' : o.payment_status;
    await client.query(
      `UPDATE orders SET status = 'cancelled', payment_status = $1,
         status_log = status_log || jsonb_build_array(jsonb_build_object('status', 'cancelled', 'at', $2::bigint))
       WHERE id = $3`,
      [pay, Date.now(), params.id]);
    await client.query('COMMIT');
    return { ok: true, status: 'cancelled', paymentStatus: pay };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});
