import { route, readJson } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { resolvePromo } from '@/lib/promos.js';
export const dynamic = 'force-dynamic';

// Customer types a code in the cart. `subtotal` (optional) lets us also check the minimum order.
export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3);
  const subtotal = b.subtotal === undefined || b.subtotal === null ? null : Number(b.subtotal);
  const p = await resolvePromo(pool, String(b.code || '').slice(0, 30), Number.isFinite(subtotal) ? subtotal : null, false);
  return { code: p.code, percent: p.percent, minOrder: p.minOrder };
});
