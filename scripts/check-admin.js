/* Read-only check of the admin accounts. Shows every account with its role, and checks an email (and optionally a
   password) against the OLDEST ACTIVE OWNER, which is the account reset-admin.js and set-admin-email.js would change.
   Exits with an error if there is no active Owner. Never prints a password or hash, and never changes anything.
   Usage: node scripts/check-admin.js [email] [password] */
import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
const pw = String(process.argv[3] || '');
const MAX_LISTED = 50;

try {
  const { rows: all } = await pool.query('SELECT id, email, role, active FROM admins ORDER BY created_at, id');
  const owner = all.find(a => a.role === 'owner' && a.active);

  console.log('Admin accounts    :', all.length);
  for (const a of all.slice(0, MAX_LISTED)) console.log(`  - ${a.role}${a.active ? '' : ' (disabled)'}: ${a.email}`);
  if (all.length > MAX_LISTED) console.log(`  ... and ${all.length - MAX_LISTED} more`);

  if (!owner) {
    console.log('Active Owner      : (none)');
    console.error('No active Owner account found. reset-admin.js and set-admin-email.js will refuse to run.');
    process.exitCode = 1;
  } else {
    console.log('Oldest active Owner:', owner.email);
    console.log('Role              :', owner.role);
  }

  if (email) {
    const match = all.find(a => a.email.toLowerCase() === email);
    if (owner && match && match.id === owner.id) console.log('Email you typed   :', email, '-> MATCHES the oldest active Owner');
    else if (match) console.log('Email you typed   :', email, `-> belongs to a ${match.role} account${match.active ? '' : ' (disabled)'}, not the oldest active Owner`);
    else console.log('Email you typed   :', email, '-> DOES NOT MATCH any admin account');

    if (pw) {
      if (owner && match && match.id === owner.id) {
        const { rows } = await pool.query('SELECT password FROM admins WHERE id = $1', [owner.id]);
        console.log('Password check    :', rows[0] && auth.checkPassword(pw, rows[0].password) ? 'CORRECT' : 'WRONG');
      } else {
        console.log('Password check    : skipped (the email is not the oldest active Owner)');
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
