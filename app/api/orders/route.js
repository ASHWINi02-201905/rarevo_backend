import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser, str, PAYMENTS, PROOF_PAYMENT } from '@/lib/store.js';
import { createOrder, expireStale, orderOut, cleanProof } from '@/lib/orders.js';
import { notifyNewOrder } from '@/lib/notify.js';
import { gatewayOn, keyId, createGatewayOrder } from '@/lib/payments.js';

/* Place an order.
   - Cash on delivery: order is placed immediately.
   - UPI / card / net banking: stock is held, a Razorpay order is created and returned as `gateway`;
     the store opens Razorpay Checkout and then calls /api/payments/verify. */
export const POST = route(async ({ req }) => {
  // Guests may order. A request that carries a token must still be a valid signed-in user.
  const user = req.headers.get('authorization') ? await requireUser(req) : null;
  const b = await readJson(req, 2e6);   // larger because a payment-proof image can be attached
  const s = b.shipping || {};
  const ship = { name: str(s.name, 80), phone: str(s.phone, 15), address: str(s.address, 300), city: str(s.city, 80), pin: str(s.pin, 6) };

  if (!ship.name || !ship.address || !ship.city) throw new HttpError(400, 'Please fill in your delivery details');
  if (!/^[6-9][0-9]{9}$/.test(ship.phone)) throw new HttpError(400, 'Enter a 10-digit Indian mobile number');
  if (!/^[0-9]{6}$/.test(ship.pin)) throw new HttpError(400, 'Enter a 6-digit PIN code');

  const payment = PAYMENTS.includes(b.payment) ? b.payment : 'Cash on delivery';
  const cod = payment === 'Cash on delivery';
  const manual = payment === PROOF_PAYMENT;           // paid by transfer, proof image attached
  const proof = manual ? cleanProof(b.paymentProof) : '';   // refuses the order if the proof is missing or invalid
  const offline = cod || manual;
  if (!offline && !gatewayOn()) throw new HttpError(503, 'Online payment is not available right now. Please choose Cash on delivery.');

  await expireStale();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await createOrder(client, {
      user, shipping: ship, items: b.items, promo: b.promo, payment,
      status: offline ? 'placed' : 'pending_payment',
      paymentStatus: cod ? 'cod' : 'pending',   // a proof order stays 'pending' until an admin verifies it and marks it paid
      provider: cod ? 'cod' : manual ? 'manual' : 'razorpay', source: 'store'
    });
    if (manual) {
      await client.query('UPDATE orders SET payment_proof=$2 WHERE id=$1', [order.id, proof]);
      order.hasProof = true;
    }

    let gateway = null;
    if (!offline) {
      const g = await createGatewayOrder({ amountRupees: order.total, receipt: order.id, notes: { order_id: order.id } });
      order.gatewayOrderId = g.id;
      await client.query('UPDATE orders SET gateway_order_id=$2 WHERE id=$1', [order.id, g.id]);
      gateway = {
        key: keyId(), orderId: g.id, amount: g.amount, currency: g.currency, name: 'RAREVO',
        prefill: { name: user ? user.name : ship.name, email: user ? user.email : '', contact: ship.phone },
        method: { 'UPI': 'upi', 'Credit / debit card': 'card', 'Net banking': 'netbanking' }[payment]
      };
    }
    await client.query('COMMIT');
    if (offline) notifyNewOrder(order.id);   // online orders are announced once the payment is confirmed
    return { order: orderOut(order), gateway };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
