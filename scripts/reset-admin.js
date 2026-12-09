/* Reset the sign-in email and password of the OLDEST ACTIVE OWNER.
   It never touches any other admin and never falls back to another role. It does not change any role or active status.
   Usage: node scripts/reset-admin.js you@example.com NewPassword123 */
import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';
import cfg from '../lib/config.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const OWNER_SQL = `SELECT id, email, role, active FROM admins WHERE role = 'owner' AND active = TRUE ORDER BY created_at, id LIMIT 1`;

const email = String(process.argv[2] || '').trim().toLowerCase();
const pw = String(process.argv[3] || '');

async function explainNoOwner() {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM admins');
  if (!rows[0].n) {
    console.error('No admin accounts exist yet, so there is nothing to reset. Nothing was changed.');
  } else {
    console.error(
      `No active Owner account found (${rows[0].n} admin account(s) exist, but none is an active Owner). Nothing was changed.\n` +
      'This script only ever changes an active Owner and never falls back to another role.\n' +
      'Fixing this needs a manual change by the database owner.'
    );
  }
}

async function main() {
  if (!EMAIL_RE.test(email) || pw.length < 8 || pw === cfg.DEFAULT_PW) {
    console.log('Usage: node scripts/reset-admin.js you@example.com NewPassword123');
    process.exitCode = 1;
    return;
  }

  const found = await pool.query(OWNER_SQL);
  const owner = found.rows[0];
  if (!owner) { await explainNoOwner(); process.exitCode = 1; return; }

  const taken = await pool.query('SELECT 1 FROM admins WHERE lower(email) = $1 AND id <> $2 LIMIT 1', [email, owner.id]);
  if (taken.rows.length) {
    console.error('That email already belongs to another admin account. Nothing was changed.');
    process.exitCode = 1;
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Guarded: only still an active Owner. Only email, password and the forced-change flag are written; never role or active.
    const upd = await client.query(
      `UPDATE admins SET email = $1, password = $2, must_change = false WHERE id = $3 AND role = 'owner' AND active = TRUE RETURNING id`,
      [email, auth.hashPassword(pw), owner.id]
    );
    if (!upd.rows.length) {
      await client.query('ROLLBACK');
      console.error('The Owner account changed while this script was running. Nothing was changed. Run it again.');
      process.exitCode = 1;
      return;
    }
    await client.query('DELETE FROM sessions WHERE admin_id = $1', [owner.id]);
    await client.query('COMMIT');
    console.log(`Owner account updated (${owner.email} -> ${email}). Sign in with the new email and password.`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

try {
  await main();
} catch (error) {
  console.error(error && error.code === '23505' ? 'That email already belongs to another admin account. Nothing was changed.' : error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
