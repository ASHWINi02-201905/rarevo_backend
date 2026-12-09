/* New-order alerts: a WhatsApp message to the RAREVO number and a push notification to every subscribed admin browser.
   Never throws: a failed alert must never fail or slow down an order. Each order is announced once (orders.notified_at). */
import { setVapidDetails, sendNotification } from 'web-push';
import pool from './postgres.js';
import { ORDER_COLS } from './orders.js';
import { sendMail, enabled as smtpOn } from './mail.js';

const env = k => (process.env[k] || '').trim();
const money = n => 'Rs.' + Number(n || 0).toLocaleString('en-IN');

export const whatsappOn = () => !!(env('WHATSAPP_TOKEN') && env('WHATSAPP_PHONE_ID') && env('WHATSAPP_TO'));
export const emailOn = () => smtpOn();
export const pushOn = () => !!(env('VAPID_PUBLIC_KEY') && env('VAPID_PRIVATE_KEY'));
export const vapidPublicKey = () => env('VAPID_PUBLIC_KEY');

let vapidSet = false;
function initPush() {
  if (vapidSet || !pushOn()) return pushOn();
  setVapidDetails(env('VAPID_SUBJECT') || 'mailto:admin@rarevo.in', env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
  vapidSet = true;
  return true;
}

const itemsLine = o => (o.items || []).map(i => `${i.name}${i.size ? ' (' + i.size + ')' : ''} x${i.qty}`).join(', ');
const addr = o => [o.shipping.address, o.shipping.city, o.shipping.pin].filter(Boolean).join(', ');
const payLine = o => o.paymentStatus === 'paid' ? `${o.payment} (PAID)` : o.payment;

function whatsappBody(o) {
  return [
    `New RAREVO order #${o.id}`,
    `Customer: ${o.shipping.name || o.customerName}, ${o.shipping.phone || '-'}`,
    `Items: ${itemsLine(o)}`,
    `Total: ${money(o.total)}  |  ${payLine(o)}`,
    `Deliver to: ${addr(o) || '-'}`
  ].join('\n');
}

// WhatsApp template parameters may not contain new lines, tabs or runs of spaces.
const flat = s => String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 900) || '-';

async function sendWhatsApp(o) {
  if (!whatsappOn()) return false;
  const template = env('WHATSAPP_TEMPLATE');
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual' };
  const payload = template
    ? { ...base, type: 'template', template: { name: template, language: { code: env('WHATSAPP_TEMPLATE_LANG') || 'en' }, components: [{ type: 'body', parameters:
        // Template body: "New order {{1}} from {{2}} ({{3}}). Items: {{4}}. Total {{5}}, {{6}}. Deliver to: {{7}}"
        [o.id, o.shipping.name || o.customerName, o.shipping.phone, itemsLine(o), money(o.total), payLine(o), addr(o)].map(t => ({ type: 'text', text: flat(t) })) }] } }
    : { ...base, type: 'text', text: { body: whatsappBody(o) } };

  let sent = 0;
  for (const to of env('WHATSAPP_TO').split(',').map(s => s.replace(/\D/g, '')).filter(Boolean)) {
    try {
      const r = await fetch(`https://graph.facebook.com/${env('WHATSAPP_API_VERSION') || 'v21.0'}/${env('WHATSAPP_PHONE_ID')}/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env('WHATSAPP_TOKEN'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, to }),
        signal: AbortSignal.timeout(10000)
      });
      if (r.ok) sent++;
      else console.error('whatsapp notify failed', r.status, (await r.text()).slice(0, 300));
    } catch (e) { console.error('whatsapp notify error', e.message); }
  }
  return sent > 0;
}

/* Email to every admin login (admins table) plus anyone in ADMIN_ALERT_EMAIL (comma separated). */
async function sendEmail(o) {
  if (!emailOn()) return false;
  const to = new Set((env('ADMIN_ALERT_EMAIL') || 'madgulaashwini03@gmail.com').split(',').map(x => x.trim()).filter(Boolean));
  (await pool.query('SELECT email FROM admins')).rows.forEach(r => r.email && to.add(r.email.trim()));
  let sent = 0;
  for (const t of to) {
    try { await sendMail({ to: t, subject: `New RAREVO order #${o.id} - ${money(o.total)}`, text: whatsappBody(o) + '\n\nOpen the admin panel to process it.' }); sent++; }
    catch (e) { console.error('email notify failed', t, e.message); }
  }
  return sent > 0;
}

async function sendPush(o) {
  if (!initPush()) return false;
  const { rows } = await pool.query('SELECT endpoint, p256dh, auth FROM push_subscriptions');
  if (!rows.length) return false;
  const msg = JSON.stringify({
    title: `New order ${money(o.total)}`,
    body: `#${o.id} · ${o.shipping.name || o.customerName} · ${itemsLine(o)}`.slice(0, 180),
    tag: 'order-' + o.id, orderId: o.id
  });
  let sent = 0;
  await Promise.all(rows.map(async s => {
    try {
      await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, msg, { TTL: 86400, urgency: 'high' });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [s.endpoint]).catch(() => {});
      else console.error('push notify error', e.statusCode || e.message);
    }
  }));
  return sent > 0;
}

/* Announce one website order. Safe to call from several places (COD, verify, webhook): only the first call does anything. */
export async function notifyNewOrder(orderId) {
  try {
    if (!whatsappOn() && !pushOn() && !emailOn()) return;
    const claim = await pool.query(
      `UPDATE orders SET notified_at=$2 WHERE id=$1 AND notified_at IS NULL AND source='store' AND status='placed' RETURNING id`,
      [orderId, Date.now()]);
    if (!claim.rows.length) return;
    const { rows } = await pool.query(`SELECT ${ORDER_COLS} FROM orders WHERE id=$1`, [orderId]);
    const o = rows[0];
    if (!o) return;
    const [wa, em, pu] = await Promise.all([sendWhatsApp(o).catch(() => false), sendEmail(o).catch(() => false), sendPush(o).catch(e => { console.error('push', e.message); return false; })]);
    // Nothing got through: let a later call (e.g. a webhook retry) try again.
    if (!wa && !em && !pu) await pool.query('UPDATE orders SET notified_at=NULL WHERE id=$1', [orderId]).catch(() => {});
  } catch (e) { console.error('notifyNewOrder', e.message); }
}
