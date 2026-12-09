import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  await requirePermission(req, 'customers.read');
  const { rows } = await pool.query(`
    SELECT u.id, u.name, u.email, u.created_at AS "createdAt",
           COUNT(o.id)::int AS orders,
           COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::float8 AS spent
    FROM users u
    LEFT JOIN orders o ON o.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `);
  return { customers: rows };
});
