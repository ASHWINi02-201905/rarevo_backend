/* Store-wide settings kept in one small key/value table (created on first use). */
import pool from './postgres.js';
import { PAYMENTS } from './store.js';
import { gatewayOn } from './payments.js';

let ready = null;
const init = () => (ready ||= pool.query(`CREATE TABLE IF NOT EXISTS store_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL)`).catch(e => { ready = null; throw e; }));

export async function getSetting(key, fallback) {
  await init();
  const r = await pool.query('SELECT value FROM store_settings WHERE key = $1', [key]);
  return r.rows.length ? r.rows[0].value : fallback;
}
export async function setSetting(key, value) {
  await init();
  await pool.query(`INSERT INTO store_settings (key, value) VALUES ($1, $2::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

// Which payment methods the admin has switched on (default: all).
export const ONLINE = PAYMENTS.filter(m => m !== 'Cash on delivery');
export async function paymentSettings() {
  const v = await getSetting('payments', null);
  const on = Array.isArray(v && v.enabled) ? v.enabled.filter(m => PAYMENTS.includes(m)) : PAYMENTS.slice();
  return { enabled: on };
}
// What the store may actually offer: online methods only when the gateway has keys.
export async function availableMethods() {
  const { enabled } = await paymentSettings();
  const live = gatewayOn();
  const methods = PAYMENTS.filter(m => enabled.includes(m) && (m === 'Cash on delivery' || live));
  return methods.length ? methods : ['Cash on delivery'];
}
