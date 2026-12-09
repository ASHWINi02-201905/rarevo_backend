import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  await requirePermission(req, 'stats.read');
  const { rows } = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM products) AS products,
      (SELECT COUNT(*)::int FROM orders) AS orders,
      (SELECT COUNT(*)::int FROM users) AS customers,
      COALESCE((SELECT SUM(total) FROM orders WHERE status NOT IN ('cancelled','pending_payment')), 0)::float8 AS revenue
  `);
  return rows[0];
});
