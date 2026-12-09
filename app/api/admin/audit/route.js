import { route } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import { cleanAuditQuery, auditOut } from '@/lib/admins.js';

export const dynamic = 'force-dynamic';

// Read-only. One fixed statement; every value goes in as a parameter, nothing from the request is put into the SQL text.
const AUDIT_SQL = `SELECT id, actor_id, actor_email, action, target_id, target_email, detail, created_at FROM admin_audit WHERE ($1::bigint IS NULL OR id < $1) AND ($2::text IS NULL OR action = $2) AND ($3::text IS NULL OR target_id = $3) ORDER BY id DESC LIMIT $4`;

// Recent admin-management history, newest first (Owner only).
//   ?limit=50 (1-200)   ?before=<id> (page cursor, from nextBefore)   ?action=admin.disable   ?target=<admin id>
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'admins.manage');
  const q = cleanAuditQuery(new URL(req.url).searchParams);
  const { rows } = await pool.query(AUDIT_SQL, [q.before, q.action, q.target, q.limit + 1]);   // one extra row tells us whether another page exists
  const entries = rows.slice(0, q.limit).map(auditOut);
  return { entries, nextBefore: rows.length > q.limit ? entries[entries.length - 1].id : null };
});
