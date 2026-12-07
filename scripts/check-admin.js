import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
const pw = String(process.argv[3] || '');
try {
  const { rows } = await pool.query('SELECT id, email, password FROM admins ORDER BY created_at LIMIT 1');
  const admin = rows[0];
  console.log('Admin accounts    :', (await pool.query('SELECT COUNT(*)::int AS n FROM admins')).rows[0].n);
  console.log('Stored admin email:', admin?.email || '(none)');
  if (email) console.log('Email you typed   :', email, admin?.email === email ? '-> MATCHES' : '-> DOES NOT MATCH the first admin');
  if (email && pw && admin) console.log('Password check    :', auth.checkPassword(pw, admin.password) ? 'CORRECT' : 'WRONG');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
