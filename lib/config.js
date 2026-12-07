import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Next.js loads .env / .env.local itself. Scripts (node scripts/*.js) load them via loadEnv() below.
export function loadEnv() {
  for (const name of ['.env.local', '.env']) {
    try {
      fs.readFileSync(path.join(process.cwd(), name), 'utf8').split(/\r?\n/).forEach(l => {
        const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && !l.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      });
    } catch (e) { /* file not present */ }
  }
}
loadEnv();

const ROOT = process.cwd();
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(ROOT, 'uploads');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { /* read-only disk: fine when JWT_SECRET is set */ }

let secret = process.env.JWT_SECRET;
if (!secret) {
  const f = path.join(DATA_DIR, 'secret.key');
  try { secret = fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* none yet */ }
  if (!secret) {
    secret = crypto.randomBytes(48).toString('hex');
    try { fs.writeFileSync(f, secret, { mode: 0o600 }); } catch (e) { console.warn('Set JWT_SECRET in .env.local: could not save a generated one.'); }
  }
}

const cfg = {
  ROOT, DATA_DIR, UPLOAD_DIR,
  ADMIN_EMAIL: (process.env.ADMIN_EMAIL || 'admin@rarevo.in').toLowerCase(),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'Rarevo@2026',
  DEFAULT_PW: 'Rarevo@2026',
  PUBLIC_URL: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),   // the store
  ADMIN_URL: (process.env.ADMIN_URL || 'http://localhost:3001').replace(/\/$/, ''),    // the admin panel
  SECRET: secret,
  FREE_SHIPPING_ABOVE: 1999,
  SHIPPING_FEE: 99,
  PROMOS: { RAREVO10: 10 }
};
export default cfg;
