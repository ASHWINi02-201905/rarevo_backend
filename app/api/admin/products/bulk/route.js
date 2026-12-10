import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission, assertCategory, STATUSES } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

/* Change many products at once.
   body: { ids: [...], set: { category?, status?, isNew?, bestSeller?, trending? } }   or   { ids: [...], delete: true } */
export const POST = route(async ({ req }) => {
  await requirePermission(req, 'products.write');
  const b = await readJson(req, 200e3);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String).filter(x => x && x.length <= 80))].slice(0, 5000);
  if (!ids.length) throw new HttpError(400, 'Select at least one product');

  if (b.delete === true) {
    const r = await pool.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids]);
    return { deleted: r.rowCount };
  }

  const s = b.set && typeof b.set === 'object' ? b.set : {};
  const cols = [], vals = [ids];
  const add = (col, v) => { vals.push(v); cols.push(`${col} = $${vals.length}`); };
  if (s.category !== undefined) {
    if (typeof s.category !== 'string' || !s.category || s.category.length > 40) throw new HttpError(400, 'Choose a category');
    await assertCategory(s.category); add('category', s.category);
  }
  if (s.status !== undefined) {
    if (!STATUSES.includes(s.status)) throw new HttpError(400, 'Invalid status');
    if (s.status === 'published') {
      const bad = await pool.query(`SELECT COUNT(*)::int AS n FROM products WHERE id = ANY($1::text[]) AND jsonb_array_length(images) = 0`, [ids]);
      if (bad.rows[0].n) throw new HttpError(400, `${bad.rows[0].n} of the selected products have no photo, so they cannot be published`);
    }
    add('status', s.status);
  }
  if (s.isNew !== undefined) add('is_new', !!s.isNew);
  if (s.bestSeller !== undefined) add('best_seller', !!s.bestSeller);
  if (s.trending !== undefined) add('trending', !!s.trending);
  if (!cols.length) throw new HttpError(400, 'Nothing to change');

  const r = await pool.query(`UPDATE products SET ${cols.join(', ')} WHERE id = ANY($1::text[])`, vals);
  return { updated: r.rowCount };
});
