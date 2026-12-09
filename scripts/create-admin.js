/*
 * Creates the FIRST admin (an Owner) from ADMIN_EMAIL / ADMIN_PASSWORD. Safe to run on every start.
 *  - If ANY admin already exists, it does nothing: it never promotes, edits or adds an account.
 *  - Otherwise it creates exactly one account, with the Owner role set explicitly.
 *  - A database lock makes sure two starting instances cannot both create one.
 */
import crypto from 'node:crypto';
import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';
import cfg from '../lib/config.js';

try {
  if (!cfg.ADMIN_EMAIL || !cfg.ADMIN_PASSWORD) {
    throw new Error('ADMIN_EMAIL or ADMIN_PASSWORD is missing in the environment.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [727001]);

    const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM admins');

    if (rows[0].n > 0) {
      await client.query('COMMIT');
      console.log('An admin already exists. No account was created or changed.');
    } else {
      await client.query(
        `INSERT INTO admins (id, name, email, password, must_change, role, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          'a' + crypto.randomUUID(),
          'Admin',
          cfg.ADMIN_EMAIL.toLowerCase().trim(),
          auth.hashPassword(cfg.ADMIN_PASSWORD),
          false,
          'owner',
          Date.now()
        ]
      );
      await client.query('COMMIT');
      console.log('Rarevo Owner account created:', cfg.ADMIN_EMAIL);
    }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
} catch (error) {
  console.error('Admin creation failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
