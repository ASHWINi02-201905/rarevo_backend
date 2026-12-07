/* Razorpay helpers (no SDK needed, uses the REST API). */
import crypto from 'node:crypto';
import { HttpError } from './http.js';

const env = k => (process.env[k] || '').trim();

export const gatewayOn = () => !!(env('RAZORPAY_KEY_ID') && env('RAZORPAY_KEY_SECRET'));
export const keyId = () => env('RAZORPAY_KEY_ID');
export const HOLD_MIN = Number(env('PAYMENT_HOLD_MIN')) || 30;

const eq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function createGatewayOrder({ amountRupees, receipt, notes }) {
  if (!gatewayOn()) throw new HttpError(503, 'Online payment is not available right now. Please choose Cash on delivery.');
  const auth = Buffer.from(env('RAZORPAY_KEY_ID') + ':' + env('RAZORPAY_KEY_SECRET')).toString('base64');
  let r, j = {};
  try {
    r = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Math.round(amountRupees * 100), currency: 'INR', receipt, notes })
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    throw new HttpError(502, 'Could not reach the payment gateway. Please try again.');
  }
  if (!r.ok || !j.id) {
    console.error('Razorpay order error', r.status, j);
    throw new HttpError(502, 'Could not start the payment. Please try again.');
  }
  return j; // { id, amount, currency, ... }
}

// Checkout success signature: HMAC_SHA256(order_id|payment_id, key_secret)
export function verifyPayment(gatewayOrderId, paymentId, signature) {
  const expected = crypto.createHmac('sha256', env('RAZORPAY_KEY_SECRET'))
    .update(gatewayOrderId + '|' + paymentId).digest('hex');
  return eq(expected, signature || '');
}

export function verifyWebhook(rawBody, signature) {
  const secret = env('RAZORPAY_WEBHOOK_SECRET');
  if (!secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return eq(expected, signature || '');
}
