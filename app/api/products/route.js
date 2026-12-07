
import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { productOut } from '@/lib/store.js';
import { expireStale } from '@/lib/orders.js';

export const dynamic = 'force-dynamic';

export const GET = route(async () => {
  await expireStale();
  const { rows } = await pool.query(`
    SELECT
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
    WHERE status = 'published'
    ORDER BY created_at DESC
  `);

  return {
    products: rows.map(productOut)
  };
});
