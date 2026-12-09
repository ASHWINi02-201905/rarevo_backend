import { route, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

// Staff only: returns the payment proof image (a data URL) uploaded by the customer at checkout.
export const GET = route(async ({ req, params }) => {
  await requirePermission(req, 'orders.read');
  const { rows } = await pool.query('SELECT payment_proof FROM orders WHERE id = $1', [params.id]);
  if (!rows.length) throw new HttpError(404, 'Order not found');
  if (!rows[0].payment_proof) throw new HttpError(404, 'This order has no payment proof');
  return { proof: rows[0].payment_proof };
});
