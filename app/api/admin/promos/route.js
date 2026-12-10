import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { PROMO_COLS, promoOut, cleanPromo } from '@/lib/promos.js';
export const dynamic = 'force-dynamic';

// List every discount code with its status and how often it has been used.
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'discounts.read');
  const { rows } = await pool.query(`SELECT ${PROMO_COLS} FROM promo_codes ORDER BY created_at DESC`);
  return { promos: rows.map(promoOut) };
});

// Add a new discount code.
export const POST = route(async ({ req }) => {
  const admin = await requirePermission(req, 'discounts.manage');
  const c = cleanPromo(await readJson(req, 5e3), null);
  const dup = await pool.query('SELECT 1 FROM promo_codes WHERE code = $1', [c.code]);
  if (dup.rowCount) throw new HttpError(409, 'That code already exists. Edit it instead, or choose another name');
  const r = await pool.query(
    `INSERT INTO promo_codes (code, percent, description, active, min_order, max_uses, starts_at, expires_at, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${PROMO_COLS}`,
    [c.code, c.percent, c.description, c.active, c.minOrder, c.maxUses, c.startsAt, c.expiresAt, admin.email || admin.name || String(admin.id), Date.now()]);
  return { promo: promoOut(r.rows[0]) };
});
