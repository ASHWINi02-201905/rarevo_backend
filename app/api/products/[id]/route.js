
import { route, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { productOut } from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ params }) => {
  const result = await pool.query(
    `SELECT
       id,
       handle,
       name,
       description,
       sku,
       category,
       price,
       mrp,
       stock,
       status,
       is_new AS "isNew", best_seller AS "bestSeller", trending,
       aspect,
       images,
       created_at AS "createdAt"
     FROM products
     WHERE (id = $1 OR handle = $1)
       AND status = 'published'
     LIMIT 1`,
    [params.id]
  );

  const p = result.rows[0];

  if (!p) {
    throw new HttpError(404, 'Product not found');
  }

  return {
    product: productOut(p)
  };
});
