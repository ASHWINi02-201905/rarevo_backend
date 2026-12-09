import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission } from '@/lib/store.js';
import {
  ADMIN_COLS, adminListOut, cleanAdminId, cleanAdminPatch,
  beginAdminChange, lockActiveOwners, assertOwnerRemains, writeAudit
} from '@/lib/admins.js';

export const dynamic = 'force-dynamic';

// Change an admin's name, role, or active status (Owner only). Email cannot be changed here.
// Role changes and disabling sign that admin out everywhere. You cannot change your own role or active status.
export const PATCH = route(async ({ req, params }) => {
  const actor = await requirePermission(req, 'admins.manage');
  const id = cleanAdminId(params.id);
  const want = cleanAdminPatch(await readJson(req, 10e3));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await beginAdminChange(client, actor.id);

    const cur = await client.query(`SELECT ${ADMIN_COLS} FROM admins WHERE id = $1 FOR UPDATE`, [id]);
    const before = cur.rows[0];
    if (!before) throw new HttpError(404, 'Admin not found.');

    const roleChanged = 'role' in want && want.role !== before.role;
    const activeChanged = 'active' in want && want.active !== !!before.active;
    const nameChanged = 'name' in want && want.name !== before.name;

    if (id === actor.id && (roleChanged || activeChanged)) {
      throw new HttpError(409, 'You cannot change your own role or disable your own account.');
    }
    if (!roleChanged && !activeChanged && !nameChanged) {
      await client.query('ROLLBACK');
      return { admin: adminListOut(before) };      // nothing to do: no change, no audit row
    }

    await lockActiveOwners(client);
    const upd = await client.query(
      `UPDATE admins SET name = $1, role = $2, active = $3 WHERE id = $4 RETURNING ${ADMIN_COLS}`,
      [nameChanged ? want.name : before.name, roleChanged ? want.role : before.role, activeChanged ? want.active : !!before.active, id]
    );
    const after = adminListOut(upd.rows[0]);

    // A role change or a disable ends every session of that admin straight away.
    if (roleChanged || (activeChanged && want.active === false)) {
      await client.query('DELETE FROM sessions WHERE admin_id = $1', [id]);
    }
    // Last-Owner rule: refuse (and undo everything) if no active Owner would be left.
    await assertOwnerRemains(client);

    if (roleChanged) await writeAudit(client, actor, 'admin.role_change', after, { from: before.role, to: after.role });
    if (activeChanged) await writeAudit(client, actor, after.active ? 'admin.enable' : 'admin.disable', after, {});
    if (nameChanged) await writeAudit(client, actor, 'admin.rename', after, { from: before.name, to: after.name });

    await client.query('COMMIT');
    return { admin: after };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
});
