import './config.js';
import pg from 'pg';

// BIGINT (timestamps in ms) comes back from pg as a string by default; the app and admin panel expect numbers.
pg.types.setTypeParser(20, v => Number(v));

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is missing. Copy .env.example to .env.local and add your Neon connection string.');
}

const local = /@(localhost|127\.0\.0\.1)/.test(process.env.DATABASE_URL || '');
const useSsl = String(process.env.DATABASE_SSL ?? (local ? 'false' : 'true')).toLowerCase() !== 'false';

// One shared pool, even when Next.js reloads modules in development.
const pool = (globalThis.__rvPool ||= new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 10
}));
pool.on?.('error', e => console.error('Database connection error:', e.message));

export default pool;
