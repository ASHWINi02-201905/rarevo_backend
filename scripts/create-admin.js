
/*
 * Creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD.
 * Creates an account only if no admin exists.
 *
 * Usage: npm run admin:create
 */

import crypto from 'node:crypto';
import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';
import cfg from '../lib/config.js';

try {
  const { rows } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM admins'
  );

  if (rows[0].n > 0) {
    console.log(
      'An admin already exists. Nothing created.'
    );
    console.log(
      'To change it: node scripts/reset-admin.js email password'
    );
  } else {
    await pool.query(
      `INSERT INTO admins
       (id, name, email, password, must_change, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        'a' + crypto.randomUUID(),
        'Admin',
        cfg.ADMIN_EMAIL,
        auth.hashPassword(cfg.ADMIN_PASSWORD),
        cfg.ADMIN_PASSWORD === cfg.DEFAULT_PW,
        Date.now()
      ]
    );

    console.log('Admin created:', cfg.ADMIN_EMAIL);
  }
} catch (error) {
  console.error('Admin creation failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
