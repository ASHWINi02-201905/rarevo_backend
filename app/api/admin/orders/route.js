
import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { ORDER_COLS, orderOut, expireStale, createOrder } from '@/lib/orders.js';
import { readJson, HttpError } from '@/lib/http.js';
import { ADMIN_PAYMENTS, str } from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  await requirePermission(req, 'orders.read');

  await expireStale();
  const { rows } = await pool.query(`SELECT ${ORDER_COLS} FROM orders ORDER BY created_at DESC`);

  return { orders: rows.map(orderOut) };
});

/* Admin cart checkout: the admin builds a cart of products (walk-in / phone / WhatsApp order) and places it.
   Stock is reduced exactly like a store order. */
export const POST = route(async ({ req }) => {
  await requirePermission(req, 'orders.write');
  const b = await readJson(req, 50e3);
  const c = b.customer || {};
  const ship = { name: str(c.name, 80), phone: str(c.phone, 15), address: str(c.address, 300), city: str(c.city, 80), pin: str(c.pin, 6) };
  if (!ship.name) throw new HttpError(400, 'Enter the customer name');
  if (ship.phone && !/^[6-9][0-9]{9}$/.test(ship.phone)) throw new HttpError(400, 'Enter a 10-digit Indian mobile number');
  const payment = ADMIN_PAYMENTS.includes(b.payment) ? b.payment : 'Cash';
  const cod = payment === 'Cash on delivery';
  const paid = !cod && !!b.paid;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await createOrder(client, {
      user: null, email: c.email, shipping: ship, items: b.items, promo: b.promo, payment,
      status: 'placed', paymentStatus: cod ? 'cod' : paid ? 'paid' : 'pending',
      provider: cod ? 'cod' : 'manual', source: 'admin', noShipping: !!b.noShipping
    });
    await client.query('COMMIT');
    return { order: orderOut(order) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
