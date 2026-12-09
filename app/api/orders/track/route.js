import { route, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { throttle, str } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

const last10 = v => String(v || '').replace(/\D/g, '').slice(-10);

// Track an order without signing in: needs the order number and the phone number used at checkout.
export const GET = route(async ({ req, ip }) => {
  throttle('t:' + ip);
  const url = new URL(req.url);
  const id = str(url.searchParams.get('id'), 40).toUpperCase();
  const phone = last10(url.searchParams.get('phone'));
  if (!id || phone.length !== 10) throw new HttpError(400, 'Enter your order number and the 10-digit phone number used at checkout');
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  const o = rows[0];
  if (!o || last10(o.shipping && o.shipping.phone) !== phone) {
    throw new HttpError(404, 'We could not find an order with these details. Check the order number and phone number.');
  }
  const s = o.shipping || {};
  return {
    order: {
      id: o.id,
      status: o.status,
      payment: o.payment,
      paymentStatus: o.payment_status,
      items: o.items,
      subtotal: o.subtotal, discount: o.discount, shippingFee: o.shipping_fee, total: o.total,
      shipping: { name: s.name || '', phone: s.phone || '', address: s.address || '', city: s.city || '', pin: s.pin || '' },
      courier: o.courier || '', trackingId: o.tracking_id || '', trackingUrl: o.tracking_url || '',
      statusLog: Array.isArray(o.status_log) ? o.status_log : [],
      createdAt: Number(o.created_at)
    }
  };
});
