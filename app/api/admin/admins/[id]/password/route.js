import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import * as auth from '@/lib/auth.js';
import { requirePermission, throttle } from '@/lib/store.js';
import {
  ADMIN_COLS, adminListOut, cleanAdminId, cleanPasswordBody, checkTempPassword,
  beginAdminChange, writeAudit
} from '@/lib/admins.js';

export const dynamic = 'force-dynamic';

// Set a new TEMPORARY password for another admin (Owner only). No email is sent; the Owner passes it on.
// The admin must choose their own password at next sign-in. All their sessions and any open reset link are ended.
// The password is never returned, logged or written to the audit log.
export const POST = route(async ({ req, params }) => {
  const actor = await requirePermission(req, 'admins.manage');
  const id = cleanAdminId(params.id);
  const pw = cleanPasswordBody(await readJson(req, 10e3));
  if (id === actor.id) throw new HttpError(409, 'To change your own password, use Change password (it asks for your current one).');
  throttle('admin-pwreset|' + actor.id);
  const hash = auth.hashPassword(pw);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await beginAdminChange(client, actor.id);

    const cur = await client.query(`SELECT ${ADMIN_COLS} FROM admins WHERE id = $1 FOR UPDATE`, [id]);
    const target = cur.rows[0];
    if (!target) throw new HttpError(404, 'Admin not found.');
    checkTempPassword(pw, target.email);             // e.g. the password may not equal that admin's email

    await client.query('UPDATE admins SET password = $1, must_change = TRUE WHERE id = $2', [hash, id]);
    await client.query('DELETE FROM sessions WHERE admin_id = $1', [id]);
    await client.query(`DELETE FROM resets WHERE account_id = $1 AND kind = 'admin'`, [id]);
    await writeAudit(client, actor, 'admin.password_reset', adminListOut(target), {});

    await client.query('COMMIT');
    return { ok: true };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
});
