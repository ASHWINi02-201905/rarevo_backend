import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';
import cfg from '../lib/config.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
const pw = String(process.argv[3] || '');
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pw.length < 8 || pw === cfg.DEFAULT_PW) {
  console.log('Usage: node scripts/reset-admin.js you@example.com NewPassword123');
  process.exit(1);
}
try {
  const { rows } = await pool.query('SELECT id FROM admins ORDER BY created_at LIMIT 1');
  if (!rows[0]) throw new Error('No admin account found.');
  await pool.query('UPDATE admins SET email=$1, password=$2, must_change=false WHERE id=$3', [email, auth.hashPassword(pw), rows[0].id]);
  await pool.query('DELETE FROM sessions WHERE admin_id=$1', [rows[0].id]);
  console.log('Admin account updated. Sign in with the new email and password.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
