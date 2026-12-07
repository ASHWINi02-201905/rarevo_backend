/* Creates all tables in Neon/PostgreSQL. Safe to run again.  Usage: npm run db:init */
import fs from 'node:fs';
import path from 'node:path';
import pool from '../lib/postgres.js';
import cfg from '../lib/config.js';

try {
  const sql = fs.readFileSync(path.join(cfg.ROOT, 'db', 'schema.sql'), 'utf8');
  await pool.query(sql);
  console.log('Database tables are ready.');
} catch (error) {
  console.error('Could not create the tables:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
