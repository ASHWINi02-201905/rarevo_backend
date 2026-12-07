import pool from '../lib/postgres.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.log('Usage: node scripts/set-admin-email.js you@example.com');
  process.exit(1);
}
try {
  const { rows } = await pool.query('SELECT id, email FROM admins ORDER BY created_at LIMIT 1');
  if (!rows[0]) throw new Error('No admin account found.');
  await pool.query('UPDATE admins SET email=$1 WHERE id=$2', [email, rows[0].id]);
  console.log(`Admin email changed: ${rows[0].email} -> ${email}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
