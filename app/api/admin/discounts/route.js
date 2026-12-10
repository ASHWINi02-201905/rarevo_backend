import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission, str } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

const LIST_SQL = `
  SELECT p.code, p.percent, p.min_order AS "minOrder", p.max_uses AS "maxUses", p.expires_at AS "expiresAt",
         p.active, p.created_at AS "createdAt",
         COUNT(o.id) FILTER (WHERE o.status <> 'cancelled')::int AS used,
         COALESCE(SUM(o.discount) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS "discountGiven",
         COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS revenue
  FROM promo_codes p LEFT JOIN orders o ON o.promo = p.code
  GROUP BY p.code ORDER BY p.created_at DESC`;

const list = async () => (await pool.query(LIST_SQL)).rows.map(r => ({ ...r, expiresAt: r.expiresAt == null ? null : Number(r.expiresAt), createdAt: Number(r.createdAt) }));
const wholeOrNull = (v, name, min) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new HttpError(400, `${name} must be a whole number of ${min} or more`);
  return n;
};

// List all discount codes with how often each was used.
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'discounts.read');
  return { discounts: await list() };
});

// Create a discount code.
export const POST = route(async ({ req }) => {
  await requirePermission(req, 'discounts.manage');
  const b = await readJson(req, 4e3);
  const code = str(b.code, 20).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9_-]{3,20}$/.test(code)) throw new HttpError(400, 'Code must be 3–20 letters or numbers (A–Z, 0–9, - or _)');
  const percent = Number(b.percent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 90) throw new HttpError(400, 'Discount must be a whole number from 1 to 90 percent');
  const minOrder = wholeOrNull(b.minOrder, 'Minimum order', 0) || 0;
  const maxUses = wholeOrNull(b.maxUses, 'Usage limit', 1);
  const expiresAt = b.expiresAt == null || b.expiresAt === '' ? null : Number(b.expiresAt);
  if (expiresAt != null && (!Number.isFinite(expiresAt) || expiresAt < Date.now())) throw new HttpError(400, 'Expiry date must be in the future');
  const r = await pool.query(
    'INSERT INTO promo_codes (code, percent, min_order, max_uses, expires_at, active, created_at) VALUES ($1,$2,$3,$4,$5,TRUE,$6) ON CONFLICT (code) DO NOTHING',
    [code, percent, minOrder, maxUses, expiresAt, Date.now()]);
  if (!r.rowCount) throw new HttpError(409, 'That code already exists');
  return { discounts: await list() };
});

// Turn a code on or off.
export const PATCH = route(async ({ req }) => {
  await requirePermission(req, 'discounts.manage');
  const b = await readJson(req, 2e3);
  const r = await pool.query('UPDATE promo_codes SET active = $2 WHERE code = $1', [str(b.code, 20).toUpperCase(), !!b.active]);
  if (!r.rowCount) throw new HttpError(404, 'Code not found');
  return { discounts: await list() };
});

// Delete a code (past orders keep their record).
export const DELETE = route(async ({ req }) => {
  await requirePermission(req, 'discounts.manage');
  const b = await readJson(req, 2e3);
  const r = await pool.query('DELETE FROM promo_codes WHERE code = $1', [str(b.code, 20).toUpperCase()]);
  if (!r.rowCount) throw new HttpError(404, 'Code not found');
  return { discounts: await list() };
});
