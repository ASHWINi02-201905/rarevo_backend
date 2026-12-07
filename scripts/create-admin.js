
/*
 * Creates the first Rarevo admin automatically.
 * Uses ADMIN_EMAIL and ADMIN_PASSWORD from Render environment variables.
 */

import crypto from 'node:crypto';
import pool from '../lib/postgres.js';
import * as auth from '../lib/auth.js';
import cfg from '../lib/config.js';

try {
  if (!cfg.ADMIN_EMAIL || !cfg.ADMIN_PASSWORD) {
    throw new Error('ADMIN_EMAIL or ADMIN_PASSWORD is missing in Render.');
  }

  const { rows } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM admins'
  );

  if (rows[0].n > 0) {
    console.log('Admin already exists. No new account created.');
  } else {
    const id = 'a' + crypto.randomUUID();

    await pool.query(
      `INSERT INTO admins
       (id, name, email, password, must_change, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        'Admin',
        cfg.ADMIN_EMAIL.toLowerCase().trim(),
        auth.hashPassword(cfg.ADMIN_PASSWORD),
        false,
        Date.now()
      ]
    );

    console.log('Rarevo admin account created:', cfg.ADMIN_EMAIL);
  }
} catch (error) {
  console.error('Admin creation failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
