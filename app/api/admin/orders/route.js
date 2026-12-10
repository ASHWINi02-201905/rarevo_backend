
import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { ORDER_COLS, orderOut, expireStale, createOrder, cleanProof } from '@/lib/orders.js';
import { readJson, HttpError } from '@/lib/http.js';
import { ADMIN_PAYMENTS, str } from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  await requirePermission(req, 'orders.read');

  await expireStale();
  // ?since=<ms> returns only orders created or paid after that time (used by the admin panel's new-order check).
  const since = Number(new URL(req.url).searchParams.get('since')) || 0;
  const { rows } = since > 0
    ? await pool.query(`SELECT ${ORDER_COLS} FROM orders WHERE created_at > $1 OR paid_at > $1 ORDER BY created_at DESC`, [since])
    : await pool.query(`SELECT ${ORDER_COLS} FROM orders ORDER BY created_at DESC`);

  return { orders: rows.map(orderOut) };
});

/* Admin cart checkout: the admin builds a cart of products (walk-in / phone / WhatsApp order) and places it.
   Stock is reduced exactly like a store order. */
export const POST = route(async ({ req }) => {
  const admin = await requirePermission(req, 'orders.write');
  const b = await readJson(req, 2e6);   // larger because an optional payment-proof image can be attached
  const c = b.customer || {};
  const ship = { name: str(c.name, 80), phone: str(c.phone, 15), address: str(c.address, 300), city: str(c.city, 80), pin: str(c.pin, 6) };
  if (!ship.name) throw new HttpError(400, 'Enter the customer name');
  if (ship.phone && !/^[6-9][0-9]{9}$/.test(ship.phone)) throw new HttpError(400, 'Enter a 10-digit Indian mobile number');
  const payment = ADMIN_PAYMENTS.includes(b.payment) ? b.payment : 'Cash';
  const cod = payment === 'Cash on delivery';
  const paid = !cod && !!b.paid;
  const proof = cleanProof(b.paymentProof);   // screenshot of the payment, added in the admin cart
  if (['UPI', 'Credit / debit card', 'Net banking'].includes(payment) && !proof) {
    throw new HttpError(400, 'Add the payment proof screenshot for online payments');
  }
  const channel = ['whatsapp', 'phone', 'walkin'].includes(b.channel) ? b.channel : '';
  // Negotiation: agreed per-item prices (items[].negotiatedPrice) and/or a flat extra discount. Validated again in createOrder.
  const ng = b.negotiation || {};
  const hasNeg = Number(ng.extraDiscount) > 0 || (Array.isArray(b.items) && b.items.some(i => i && i.negotiatedPrice !== undefined && i.negotiatedPrice !== null && i.negotiatedPrice !== ''));
  const negotiate = hasNeg ? { extraDiscount: ng.extraDiscount, note: ng.note, by: admin.email || admin.name || String(admin.id) } : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await createOrder(client, {
      user: null, email: c.email, shipping: ship, items: b.items, promo: b.promo, payment,
      status: 'placed', paymentStatus: cod ? 'cod' : paid ? 'paid' : 'pending',
      provider: cod ? 'cod' : 'manual', source: 'admin', noShipping: !!b.noShipping, channel, negotiate
    });
    if (proof) {
      await client.query('UPDATE orders SET payment_proof=$2 WHERE id=$1', [order.id, proof]);
      order.hasProof = true;
    }
    await client.query('COMMIT');
    return { order: orderOut(order) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
