/* Discount codes. Codes live in the promo_codes table and are managed from the admin panel.
   Before the table exists (db:init not run yet) the old built-in codes in config.js keep working, so checkout never breaks. */
import cfg from './config.js';
import { HttpError } from './http.js';

export const cleanCode = v => String(v == null ? '' : v).trim().toUpperCase();

const CODE_RE = /^[A-Z0-9_-]{3,20}$/;
const IST_MS = 330 * 60 * 1000;      // India is UTC+5:30; dates typed in the admin panel are India dates

export const PROMO_COLS = `code, percent, description, active, min_order AS "minOrder", max_uses AS "maxUses",
  used_count AS "usedCount", starts_at AS "startsAt", expires_at AS "expiresAt", created_by AS "createdBy", created_at AS "createdAt"`;

const hasTable = async client => {
  if (globalThis.__rvPromoTable) return true;
  const r = await client.query(`SELECT to_regclass('public.promo_codes') AS t`);
  if (r.rows[0].t) globalThis.__rvPromoTable = true;
  return !!r.rows[0].t;
};

const dateOut = ms => (ms == null ? '' : new Date(Number(ms) + IST_MS).toISOString().slice(0, 10));

export function statusOf(r, now = Date.now()) {
  if (!r.active) return 'paused';
  if (r.startsAt != null && now < Number(r.startsAt)) return 'scheduled';
  if (r.expiresAt != null && now > Number(r.expiresAt)) return 'expired';
  if (r.maxUses != null && r.usedCount >= r.maxUses) return 'used_up';
  return 'active';
}

export const promoOut = r => ({
  code: r.code, percent: r.percent, description: r.description, active: r.active,
  minOrder: r.minOrder, maxUses: r.maxUses, usedCount: r.usedCount,
  startsOn: dateOut(r.startsAt), expiresOn: dateOut(r.expiresAt),
  status: statusOf(r), createdBy: r.createdBy, createdAt: Number(r.createdAt)
});

const whole = (v, label, min, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} must be a whole number from ${min} to ${max}`);
  return n;
};

// 'YYYY-MM-DD' (or empty) -> ms at the start / end of that India day, or null.
const day = (v, label, end) => {
  if (v === '' || v == null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, `${label} must be a date`);
  const ms = Date.parse(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}+05:30`);
  if (Number.isNaN(ms)) throw new HttpError(400, `${label} must be a real date`);
  return ms;
};

/* Validate a create (existing = null) or edit body. Returns every column value. */
export function cleanPromo(b, existing) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Send the discount as a JSON object');
  const out = existing ? { ...existing } : { description: '', active: true, minOrder: 0, maxUses: null, startsAt: null, expiresAt: null };
  if (!existing) {
    out.code = cleanCode(b.code);
    if (!CODE_RE.test(out.code)) throw new HttpError(400, 'The code must be 3 to 20 letters, numbers, - or _ (no spaces)');
  }
  if (!existing || 'percent' in b) out.percent = whole(b.percent, 'Discount percentage', 1, 90);
  if ('description' in b) out.description = String(b.description || '').trim().slice(0, 120);
  if ('active' in b) out.active = b.active === true;
  if ('minOrder' in b) out.minOrder = b.minOrder === '' || b.minOrder == null ? 0 : whole(b.minOrder, 'Minimum order', 0, 10000000);
  if ('maxUses' in b) out.maxUses = b.maxUses === '' || b.maxUses == null ? null : whole(b.maxUses, 'Maximum uses', 1, 10000000);
  if ('startsOn' in b) out.startsAt = day(b.startsOn, 'Start date', false);
  if ('expiresOn' in b) out.expiresAt = day(b.expiresOn, 'Expiry date', true);
  if (out.startsAt != null && out.expiresAt != null && out.expiresAt < out.startsAt) throw new HttpError(400, 'The expiry date cannot be before the start date');
  return out;
}

/* Find a code for checkout and make sure it can be used on this order.
   lock = true inside the checkout transaction, so a code limited to N uses cannot be used N+1 times by two buyers at once. */
export async function resolvePromo(client, rawCode, subtotal, lock = true) {
  const code = cleanCode(rawCode);
  if (!code) throw new HttpError(400, 'That code isn’t valid');

  if (!(await hasTable(client))) {
    const percent = cfg.PROMOS[code];
    if (!percent) throw new HttpError(400, 'That code isn’t valid');
    return { code, percent, minOrder: 0 };
  }

  const r = await client.query(`SELECT ${PROMO_COLS} FROM promo_codes WHERE code = $1 LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [code]);
  const p = r.rows[0];
  if (!p || !p.active) throw new HttpError(400, 'That code isn’t valid');
  const s = statusOf(p);
  if (s === 'scheduled') throw new HttpError(400, 'That code isn’t active yet');
  if (s === 'expired') throw new HttpError(400, 'That code has expired');
  if (s === 'used_up') throw new HttpError(400, 'That code has been fully redeemed');
  if (subtotal != null && subtotal < p.minOrder) throw new HttpError(400, `This code needs an order of at least ₹${p.minOrder}`);
  return { code: p.code, percent: p.percent, minOrder: p.minOrder };
}

/* Count one use (inside the order transaction) or give it back when an unpaid order is released. */
export async function redeemPromo(client, code, delta = 1) {
  const c = cleanCode(code);
  if (!c || !(await hasTable(client))) return;
  await client.query('UPDATE promo_codes SET used_count = GREATEST(used_count + $2, 0) WHERE code = $1', [c, delta]);
}
