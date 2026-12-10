import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
export const dynamic = 'force-dynamic';

// Coupons the store can show at checkout: switched on, not expired, not used up.
export const GET = route(async () => {
  const r = await pool.query(`
    SELECT p.code, p.percent, p.min_order AS "minOrder"
    FROM promo_codes p LEFT JOIN orders o ON o.promo = p.code AND o.status <> 'cancelled'
    WHERE p.active AND (p.expires_at IS NULL OR p.expires_at > $1)
    GROUP BY p.code
    HAVING p.max_uses IS NULL OR COUNT(o.id) < p.max_uses
    ORDER BY p.percent DESC LIMIT 6`, [Date.now()]);
  return { coupons: r.rows };
});
