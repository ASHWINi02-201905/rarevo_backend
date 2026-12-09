
import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  const u = await requireUser(req);

  const result = await pool.query(
    `SELECT *
     FROM orders
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [u.id]
  );

  const orders = result.rows.map(o => ({
    id: o.id,
    userId: o.user_id,
    customerName: o.customer_name,
    customerEmail: o.customer_email,
    shipping: o.shipping,
    payment: o.payment,
    items: o.items,
    subtotal: o.subtotal,
    discount: o.discount,
    shippingFee: o.shipping_fee,
    total: o.total,
    promo: o.promo,
    status: o.status,
    paymentStatus: o.payment_status,
    hasProof: !!o.payment_proof,
    paidAt: o.paid_at == null ? null : Number(o.paid_at),
    courier: o.courier || '',
    trackingId: o.tracking_id || '',
    trackingUrl: o.tracking_url || '',
    statusLog: Array.isArray(o.status_log) ? o.status_log : [],
    createdAt: Number(o.created_at)
  }));

  return { orders };
});
