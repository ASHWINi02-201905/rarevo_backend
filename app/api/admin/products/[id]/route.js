import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission, cleanProduct, uniqueHandle, productOut, assertCategory } from '@/lib/store.js';

const fields = `id, handle, name, description, sku, category, price, mrp,
  stock, status, is_new AS "isNew", best_seller AS "bestSeller", trending, aspect, images, created_at AS "createdAt"`;

export const PUT = route(async ({ req, params }) => {
  await requirePermission(req, 'products.write');
  const found = await pool.query(`SELECT ${fields} FROM products WHERE id = $1 LIMIT 1`, [params.id]);
  const old = found.rows[0];
  if (!old) throw new HttpError(404, 'Product not found');
  const c = cleanProduct(await readJson(req, 200e3), old);
  if (c.category !== old.category) await assertCategory(c.category);
  const handle = c.name !== old.name ? await uniqueHandle(c.name, old.id) : old.handle;
  const result = await pool.query(
    `UPDATE products SET handle=$1, name=$2, description=$3, sku=$4,
     category=$5, price=$6, mrp=$7, stock=$8, status=$9, is_new=$10,
     best_seller=$11, trending=$12, aspect=$13, images=$14::jsonb WHERE id=$15 RETURNING ${fields}`,
    [handle, c.name, c.description, c.sku, c.category, c.price, c.mrp,
     c.stock, c.status, c.isNew, c.bestSeller, c.trending, c.aspect, JSON.stringify(c.images), params.id]
  );
  return { product: productOut(result.rows[0]) };
});

export const DELETE = route(async ({ req, params }) => {
  await requirePermission(req, 'products.write');
  const result = await pool.query('DELETE FROM products WHERE id = $1 RETURNING id', [params.id]);
  if (!result.rowCount) throw new HttpError(404, 'Product not found');
  return { deleted: true };
});
