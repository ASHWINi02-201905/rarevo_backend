import crypto from 'node:crypto';
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { requirePermission, throttle } from '@/lib/store.js';
import { ADMIN_COLS, adminListOut, cleanNewAdmin, assertActorIsOwner, writeAudit } from '@/lib/admins.js';

export const dynamic = 'force-dynamic';

// List every admin account (Owner only). The password hash is never selected.
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'admins.manage');
  const { rows } = await pool.query(`SELECT ${ADMIN_COLS} FROM admins ORDER BY created_at, id`);
  return { admins: rows.map(adminListOut) };
});

// Create an admin with a temporary password (Owner only). No email is sent; the Owner passes the password on.
// The new admin must choose their own password at first sign-in (mustChange).
export const POST = route(async ({ req }) => {
  const actor = await requirePermission(req, 'admins.manage');
  const c = cleanNewAdmin(await readJson(req, 10e3));
  // Only well-formed requests count towards the limit (10 per 10 minutes per Owner); typos are cheap and do not use it up.
  throttle('admin-create|' + actor.id);
  const hash = auth.hashPassword(c.password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertActorIsOwner(client, actor.id);
    const dup = await client.query('SELECT 1 FROM admins WHERE lower(email) = $1 LIMIT 1', [c.email]);
    if (dup.rows.length) throw new HttpError(409, 'An admin with that email already exists.');
    const ins = await client.query(
      `INSERT INTO admins (id, name, email, password, must_change, role, active, created_at)
       VALUES ($1, $2, $3, $4, TRUE, $5, TRUE, $6)
       RETURNING ${ADMIN_COLS}`,
      ['a' + crypto.randomUUID(), c.name, c.email, hash, c.role, Date.now()]
    );
    const admin = adminListOut(ins.rows[0]);
    await writeAudit(client, actor, 'admin.create', admin, { role: admin.role, name: admin.name });
    await client.query('COMMIT');
    return { admin };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e && e.code === '23505') throw new HttpError(409, 'An admin with that email already exists.');
    throw e;
  } finally {
    client.release();
  }
});
