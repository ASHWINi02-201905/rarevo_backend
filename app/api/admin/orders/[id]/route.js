import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission, ORDER_STATUSES, str } from '@/lib/store.js';
import { ORDER_COLS, orderOut } from '@/lib/orders.js';

export const PATCH = route(async ({ req, params }) => {
  await requirePermission(req, 'orders.write');
  const b = await readJson(req, 10e3);
  const PAY = ['pending', 'paid', 'cod', 'failed', 'refunded', 'refund_due'];
  const hasTracking = b.courier !== undefined || b.trackingId !== undefined || b.trackingUrl !== undefined;
  if (b.status === undefined && b.paymentStatus === undefined && !hasTracking) throw new HttpError(400, 'Nothing to update');
  const trackingUrl = b.trackingUrl === undefined ? undefined : str(b.trackingUrl, 300);
  if (trackingUrl && !/^https?:\/\//i.test(trackingUrl)) throw new HttpError(400, 'The tracking link must start with http:// or https://');
  if (b.status !== undefined && !ORDER_STATUSES.includes(b.status)) throw new HttpError(400, 'Invalid status');
  if (b.paymentStatus !== undefined && !PAY.includes(b.paymentStatus)) throw new HttpError(400, 'Invalid payment status');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [params.id]);
    const order = found.rows[0];
    if (!order) throw new HttpError(404, 'Order not found');

    const items = Array.isArray(order.items) ? order.items : [];
    const newStatus = b.status === undefined ? order.status : b.status;
    if (newStatus === 'cancelled' && order.status !== 'cancelled') {
      for (const item of items) {
        await client.query(
          'UPDATE products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL',
          [item.productId, Number(item.qty) || 0]
        );
      }
    } else if (order.status === 'cancelled' && newStatus !== 'cancelled') {
      for (const item of items) {
        const p = await client.query('SELECT stock, name FROM products WHERE id = $1 FOR UPDATE', [item.productId]);
        if (!p.rows.length) throw new HttpError(409, 'A product in this order no longer exists');
        if (p.rows[0].stock !== null) {
          if (Number(p.rows[0].stock) < Number(item.qty)) {
            throw new HttpError(409, `Not enough stock available for "${p.rows[0].name}"`);
          }
          await client.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [item.productId, Number(item.qty)]);
        }
      }
    }

    const pay = b.paymentStatus === undefined ? order.payment_status : b.paymentStatus;
    const paidAt = pay === 'paid' && order.payment_status !== 'paid' ? Date.now() : order.paid_at;
    const courier = b.courier === undefined ? order.courier : str(b.courier, 60);
    const trackingId = b.trackingId === undefined ? order.tracking_id : str(b.trackingId, 60);
    const trackUrl = trackingUrl === undefined ? order.tracking_url : trackingUrl;
    // Remember when each status was reached, so customers see dates on their tracking timeline.
    const log = Array.isArray(order.status_log) ? order.status_log : [];
    if (newStatus !== order.status) log.push({ status: newStatus, at: Date.now() });
    await client.query(
      'UPDATE orders SET status=$1, payment_status=$2, paid_at=$3, courier=$4, tracking_id=$5, tracking_url=$6, status_log=$7 WHERE id=$8',
      [newStatus, pay, paidAt, courier, trackingId, trackUrl, JSON.stringify(log), params.id]);
    const updated = await client.query(`SELECT ${ORDER_COLS} FROM orders WHERE id=$1`, [params.id]);
    await client.query('COMMIT');
    return { order: orderOut(updated.rows[0]) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});
