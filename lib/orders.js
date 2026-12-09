/* Order creation, stock reservation and payment state. Used by the store, the admin cart and the payment routes. */
import crypto from 'node:crypto';
import pool from './postgres.js';
import { HttpError } from './http.js';
import { quote, str } from './store.js';
import { HOLD_MIN } from './payments.js';

export const ORDER_COLS = `
  id, user_id AS "userId", customer_name AS "customerName", customer_email AS "customerEmail",
  shipping, payment, items, subtotal, discount, shipping_fee AS "shippingFee", total, promo, status,
  payment_status AS "paymentStatus", payment_provider AS "paymentProvider",
  gateway_order_id AS "gatewayOrderId", gateway_payment_id AS "gatewayPaymentId",
  paid_at AS "paidAt", source, created_at AS "createdAt",
  courier, tracking_id AS "trackingId", tracking_url AS "trackingUrl", status_log AS "statusLog"`;

export const orderOut = o => ({ ...o, createdAt: Number(o.createdAt), paidAt: o.paidAt == null ? null : Number(o.paidAt) });

export const newOrderId = () => 'MR' + crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();

// Take stock for every line. Stock NULL = unlimited. Fails if there is not enough.
export async function reserve(client, lines) {
  for (const l of lines) {
    const r = await client.query(
      `UPDATE products SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - $2 END
       WHERE id = $1 AND status = 'published' AND (stock IS NULL OR stock >= $2) RETURNING id`,
      [l.productId || l.product.id, l.qty]);
    if (!r.rows.length) throw new HttpError(409, `Not enough stock available for "${l.name || l.product.name}"`);
  }
}

export async function restock(client, items) {
  for (const it of items || [])
    await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [it.productId, Number(it.qty) || 0]);
}

/* Build + insert an order inside an open transaction. opts: { user, shipping, items, promo, payment, status, paymentStatus, provider, source, noShipping } */
export async function createOrder(client, o) {
  const q = await quote(o.items, o.promo, client);
  await reserve(client, q.lines);
  const shippingFee = o.noShipping ? 0 : q.shipping;
  const total = q.subtotal - q.discount + shippingFee;
  const order = {
    id: newOrderId(),
    userId: o.user ? o.user.id : null,
    customerName: o.user ? o.user.name : str(o.shipping.name, 80),
    customerEmail: o.user ? o.user.email : str(o.email, 120),
    shipping: o.shipping,
    payment: o.payment,
    items: q.lines.map(l => ({ productId: l.product.id, name: l.product.name, image: l.product.images[0] || '', size: l.size, qty: l.qty, price: l.price })),
    subtotal: q.subtotal, discount: q.discount, shippingFee, total,
    promo: q.percent ? String(o.promo).trim().toUpperCase() : '',
    status: o.status, paymentStatus: o.paymentStatus, paymentProvider: o.provider,
    gatewayOrderId: '', gatewayPaymentId: '', paidAt: o.paymentStatus === 'paid' ? Date.now() : null,
    source: o.source || 'store', createdAt: Date.now()
  };
  await client.query(
    `INSERT INTO orders (id,user_id,customer_name,customer_email,shipping,payment,items,subtotal,discount,shipping_fee,total,promo,status,
       payment_status,payment_provider,paid_at,source,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [order.id, order.userId, order.customerName, order.customerEmail, JSON.stringify(order.shipping), order.payment, JSON.stringify(order.items),
     order.subtotal, order.discount, order.shippingFee, order.total, order.promo, order.status, order.paymentStatus, order.paymentProvider,
     order.paidAt, order.source, order.createdAt]);
  return order;
}

/* Give the stock of an unpaid online order back and close it. */
export async function releaseOrder(client, order, paymentStatus = 'failed') {
  if (order.status !== 'pending_payment') return false;
  await restock(client, order.items);
  await client.query(`UPDATE orders SET status='cancelled', payment_status=$2 WHERE id=$1`, [order.id, paymentStatus]);
  return true;
}

/* Unpaid online orders older than HOLD_MIN minutes free their stock again (runs at most once a minute). */
let last = 0;
export async function expireStale(force) {
  if (!force && Date.now() - last < 60e3) return;
  last = Date.now();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM orders WHERE status='pending_payment' AND created_at < $1 FOR UPDATE SKIP LOCKED`, [Date.now() - HOLD_MIN * 60e3]);
    for (const r of rows) await releaseOrder(client, { id: r.id, status: r.status, items: r.items }, 'expired');
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('expireStale', e.message);
  } finally { client.release(); }
}

/* Mark an order paid (idempotent). If the hold already expired, try to take the stock again. */
export async function markPaid(client, order, paymentId) {
  if (order.payment_status === 'paid') return 'already';
  if (order.status === 'cancelled') {
    // Only an order the system itself released (payment window closed / expired) may be revived.
    // An order an admin cancelled by hand must not come back to life: flag it for a refund instead.
    if (!['failed', 'expired'].includes(order.payment_status)) {
      await client.query(`UPDATE orders SET payment_status='refund_due', gateway_payment_id=$2, paid_at=$3 WHERE id=$1`, [order.id, paymentId, Date.now()]);
      return 'refund_due';
    }
    try {
      await client.query('SAVEPOINT rs');
      await reserve(client, (order.items || []).map(i => ({ productId: i.productId, qty: i.qty, name: i.name })));
      await client.query('RELEASE SAVEPOINT rs');
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT rs');
      await client.query(`UPDATE orders SET payment_status='refund_due', gateway_payment_id=$2, paid_at=$3 WHERE id=$1`, [order.id, paymentId, Date.now()]);
      return 'refund_due';
    }
  }
  await client.query(`UPDATE orders SET status='placed', payment_status='paid', gateway_payment_id=$2, paid_at=$3 WHERE id=$1`, [order.id, paymentId, Date.now()]);
  return 'paid';
}
