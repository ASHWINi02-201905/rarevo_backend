/* Change the sign-in email of the OLDEST ACTIVE OWNER.
   It never touches any other admin and never falls back to another role. It does not change any role or active status.
   Usage: node scripts/set-admin-email.js you@example.com */
import pool from '../lib/postgres.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const OWNER_SQL = `SELECT id, email, role, active FROM admins WHERE role = 'owner' AND active = TRUE ORDER BY created_at, id LIMIT 1`;

const email = String(process.argv[2] || '').trim().toLowerCase();

async function explainNoOwner() {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM admins');
  if (!rows[0].n) {
    console.error('No admin accounts exist yet, so there is no email to change. Nothing was changed.');
  } else {
    console.error(
      `No active Owner account found (${rows[0].n} admin account(s) exist, but none is an active Owner). Nothing was changed.\n` +
      'This script only ever changes an active Owner and never falls back to another role.\n' +
      'Fixing this needs a manual change by the database owner.'
    );
  }
}

async function main() {
  if (!EMAIL_RE.test(email)) {
    console.log('Usage: node scripts/set-admin-email.js you@example.com');
    process.exitCode = 1;
    return;
  }

  const found = await pool.query(OWNER_SQL);
  const owner = found.rows[0];
  if (!owner) { await explainNoOwner(); process.exitCode = 1; return; }

  if (owner.email.toLowerCase() === email) {
    console.log(`The Owner email is already ${email}. Nothing was changed.`);
    return;
  }

  const taken = await pool.query('SELECT 1 FROM admins WHERE lower(email) = $1 AND id <> $2 LIMIT 1', [email, owner.id]);
  if (taken.rows.length) {
    console.error('That email already belongs to another admin account. Nothing was changed.');
    process.exitCode = 1;
    return;
  }

  // Guarded: only still an active Owner. Only the email is written; never role or active.
  const upd = await pool.query(
    `UPDATE admins SET email = $1 WHERE id = $2 AND role = 'owner' AND active = TRUE RETURNING id`,
    [email, owner.id]
  );
  if (!upd.rows.length) {
    console.error('The Owner account changed while this script was running. Nothing was changed. Run it again.');
    process.exitCode = 1;
    return;
  }
  console.log(`Owner email changed: ${owner.email} -> ${email}`);
}

try {
  await main();
} catch (error) {
  console.error(error && error.code === '23505' ? 'That email already belongs to another admin account. Nothing was changed.' : error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
