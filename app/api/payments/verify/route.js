import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';
import { markPaid, ORDER_COLS, orderOut } from '@/lib/orders.js';
import { notifyNewOrder } from '@/lib/notify.js';
import { verifyPayment } from '@/lib/payments.js';

// Called by the store after Razorpay Checkout succeeds. Confirms the signature, then marks the order paid.
export const POST = route(async ({ req }) => {
  // Guests may order. A request that carries a token must still be a valid signed-in user.
  const user = req.headers.get('authorization') ? await requireUser(req) : null;
  const b = await readJson(req, 10e3);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const f = await client.query('SELECT * FROM orders WHERE id=$1 AND user_id IS NOT DISTINCT FROM $2 FOR UPDATE', [String(b.orderId || ''), user ? user.id : null]);
    const o = f.rows[0];
    if (!o) throw new HttpError(404, 'Order not found');
    if (o.gateway_order_id !== b.razorpay_order_id || !verifyPayment(o.gateway_order_id, b.razorpay_payment_id, b.razorpay_signature))
      throw new HttpError(400, 'Payment could not be verified');
    const result = await markPaid(client, o, String(b.razorpay_payment_id));
    const out = await client.query(`SELECT ${ORDER_COLS} FROM orders WHERE id=$1`, [o.id]);
    await client.query('COMMIT');
    if (result === 'paid' || result === 'already') notifyNewOrder(o.id);
    if (result === 'refund_due') throw new HttpError(409, 'Your payment was received but the item just sold out. We will refund you shortly.');
    return { order: orderOut(out.rows[0]) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
