
import { route, readJson } from '@/lib/http.js';
import crypto from 'node:crypto';
import pool from '@/lib/postgres.js';
import {
  requirePermission,
  cleanProduct,
  uniqueHandle,
  productOut,
  assertCategory
} from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  await requirePermission(req, 'products.read');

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
    ORDER BY created_at DESC
  `);

  return { products: rows.map(productOut) };
});

export const POST = route(async ({ req }) => {
  await requirePermission(req, 'products.write');

  const c = cleanProduct(await readJson(req, 200e3));
  await assertCategory(c.category);

  const id = 'p' + crypto.randomUUID();
  const handle = await uniqueHandle(c.name);
  const createdAt = Date.now();

  const { rows } = await pool.query(
    `INSERT INTO products (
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
      is_new,
      best_seller,
      trending,
      aspect,
      images,
      created_at
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11, $12, $13, $14, $15, $16
    )
    RETURNING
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
      created_at AS "createdAt"`,
    [
      id,
      handle,
      c.name,
      c.description,
      c.sku,
      c.category,
      c.price,
      c.mrp,
      c.stock,
      c.status,
      c.isNew,
      c.bestSeller,
      c.trending,
      c.aspect,
      JSON.stringify(c.images),
      createdAt
    ]
  );

  return { product: productOut(rows[0]) };
});
