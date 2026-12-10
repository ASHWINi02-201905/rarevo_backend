import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { PROMO_COLS, promoOut, cleanPromo, cleanCode } from '@/lib/promos.js';
export const dynamic = 'force-dynamic';

// Edit a code, or pause / resume it ({ active: false }). The code name itself cannot change.
export const PATCH = route(async ({ req, params }) => {
  await requirePermission(req, 'discounts.manage');
  const code = cleanCode(params.code);
  const found = await pool.query(`SELECT ${PROMO_COLS} FROM promo_codes WHERE code = $1`, [code]);
  if (!found.rows[0]) throw new HttpError(404, 'Discount not found');
  const c = cleanPromo(await readJson(req, 5e3), found.rows[0]);
  const r = await pool.query(
    `UPDATE promo_codes SET percent=$2, description=$3, active=$4, min_order=$5, max_uses=$6, starts_at=$7, expires_at=$8
     WHERE code=$1 RETURNING ${PROMO_COLS}`,
    [code, c.percent, c.description, c.active, c.minOrder, c.maxUses, c.startsAt, c.expiresAt]);
  return { promo: promoOut(r.rows[0]) };
});

// Delete a code. Past orders keep the code name they used.
export const DELETE = route(async ({ req, params }) => {
  await requirePermission(req, 'discounts.manage');
  const r = await pool.query('DELETE FROM promo_codes WHERE code = $1 RETURNING code', [cleanCode(params.code)]);
  if (!r.rowCount) throw new HttpError(404, 'Discount not found');
  return { deleted: true };
});
