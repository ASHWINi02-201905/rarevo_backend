import { NextResponse } from 'next/server';
import pool from '@/lib/postgres.js';
import { markPaid } from '@/lib/orders.js';
import { notifyNewOrder } from '@/lib/notify.js';
import { verifyWebhook } from '@/lib/payments.js';

export const dynamic = 'force-dynamic';

// Razorpay -> server. Marks the order paid even if the customer closed the browser after paying.
export async function POST(req) {
  const raw = await req.text();
  if (!verifyWebhook(raw, req.headers.get('x-razorpay-signature'))) return NextResponse.json({ error: 'bad signature' }, { status: 400 });
  let ev; try { ev = JSON.parse(raw); } catch (e) { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  if (!['payment.captured', 'order.paid'].includes(ev.event)) return NextResponse.json({ ok: true });

  const pay = ev.payload && ev.payload.payment && ev.payload.payment.entity || {};
  const gwOrder = pay.order_id || (ev.payload.order && ev.payload.order.entity && ev.payload.order.entity.id);
  if (!gwOrder) return NextResponse.json({ ok: true });

  const client = await pool.connect();
  try {
    let paidId = null;
    await client.query('BEGIN');
    const f = await client.query('SELECT * FROM orders WHERE gateway_order_id=$1 FOR UPDATE', [gwOrder]);
    const o = f.rows[0];
    // Never trust the event alone: the money received must match the order total.
    if (o && (!pay.amount || Number(pay.amount) === Math.round(Number(o.total) * 100))) { const r = await markPaid(client, o, pay.id || ''); if (r === 'paid' || r === 'already') paidId = o.id; }
    else if (o) console.error('webhook amount mismatch', o.id, pay.amount, o.total);
    await client.query('COMMIT');
    if (paidId) notifyNewOrder(paidId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('webhook', e);
    return NextResponse.json({ error: 'retry' }, { status: 500 });
  } finally { client.release(); }
}
