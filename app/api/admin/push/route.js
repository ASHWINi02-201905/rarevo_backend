import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { pushOn, vapidPublicKey, whatsappOn } from '@/lib/notify.js';

export const dynamic = 'force-dynamic';

// Is push set up, and what is the public key the browser needs to subscribe?
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'orders.read');
  return { enabled: pushOn(), publicKey: vapidPublicKey(), whatsapp: whatsappOn() };
});

// Save this browser's push subscription (one row per browser).
export const POST = route(async ({ req }) => {
  const admin = await requirePermission(req, 'orders.read');
  if (!pushOn()) throw new HttpError(503, 'Push notifications are not set up on the server yet.');
  const b = await readJson(req, 10e3);
  const s = b.subscription || {};
  const k = s.keys || {};
  if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000 || !k.p256dh || !k.auth)
    throw new HttpError(400, 'Invalid subscription');
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, admin_id, p256dh, auth, created_at) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE SET admin_id=$2, p256dh=$3, auth=$4`,
    [s.endpoint, admin.id, String(k.p256dh).slice(0, 200), String(k.auth).slice(0, 100), Date.now()]);
  return { ok: true };
});

// Stop sending to this browser.
export const DELETE = route(async ({ req }) => {
  await requirePermission(req, 'orders.read');
  const b = await readJson(req, 4e3);
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [String(b.endpoint || '')]);
  return { ok: true };
});
