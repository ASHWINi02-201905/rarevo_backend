/* Offline check: every admin API handler has the right guard. No database, no network.
   Usage: node scripts/check-routes.js */
import fs from 'node:fs';
import path from 'node:path';
import { PERMISSIONS } from '../lib/permissions.js';

const ROOT = path.join(process.cwd(), 'app', 'api', 'admin');
const KNOWN = new Set(Object.values(PERMISSIONS).flat());

// The approved mapping: 'folder/route.js METHOD' -> permission
const DATA = {
  'products/route.js GET': 'products.read',
  'products/route.js POST': 'products.write',
  'products/[id]/route.js PUT': 'products.write',
  'products/[id]/route.js DELETE': 'products.write',
  'products/bulk/route.js POST': 'products.write',
  'categories/route.js GET': 'categories.read',
  'categories/route.js POST': 'categories.manage',
  'categories/route.js DELETE': 'categories.manage',
  'uploads/route.js POST': 'uploads.write',
  'orders/route.js GET': 'orders.read',
  'orders/route.js POST': 'orders.write',
  'orders/[id]/route.js PATCH': 'orders.write',
  'orders/[id]/proof/route.js GET': 'orders.read',
  'push/route.js GET': 'orders.read',
  'push/route.js POST': 'orders.read',
  'push/route.js DELETE': 'orders.read',
  'customers/route.js GET': 'customers.read',
  'stats/route.js GET': 'stats.read',
  'visitors/route.js GET': 'customers.read',
  'admins/route.js GET': 'admins.manage',
  'admins/route.js POST': 'admins.manage',
  'admins/[id]/route.js PATCH': 'admins.manage',
  'admins/[id]/password/route.js POST': 'admins.manage',
  'audit/route.js GET': 'admins.manage',
  'discounts/route.js GET': 'discounts.read',
  'discounts/route.js POST': 'discounts.manage',
  'discounts/route.js PATCH': 'discounts.manage',
  'discounts/route.js DELETE': 'discounts.manage',
  'settings/route.js GET': 'settings.manage',
  'settings/route.js PUT': 'settings.manage'
};
// Account routes: any signed-in admin, whatever the role.
const ACCOUNT = { 'me/route.js': 'any', 'logout/route.js': 'any', 'password/route.js': 'any' };
const PUBLIC = ['login/route.js', 'forgot/route.js', 'reset/route.js'];

let failed = 0, warned = 0;
const ok = (m) => console.log('PASS  ' + m);
const bad = (m) => { console.log('FAIL  ' + m); failed++; };
const warn = (m) => { console.log('WARN  ' + m); warned++; };

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name === 'route.js' ? [path.join(d, e.name)] : []);
}
function handlers(src) {
  const re = /export const (GET|POST|PUT|PATCH|DELETE) = route\(/g;
  const hits = [...src.matchAll(re)];
  return hits.map((m, i) => ({ method: m[1], body: src.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : src.length) }));
}

const seen = new Set();
for (const file of walk(ROOT).sort()) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const src = fs.readFileSync(file, 'utf8');
  const hs = handlers(src);
  if (!hs.length) { bad(`${rel}: no handlers found`); continue; }

  if (PUBLIC.includes(rel)) {
    for (const h of hs) {
      if (/require(Admin|Permission|AnyAdmin)\(|adminSession\(/.test(h.body)) bad(`${rel} ${h.method}: public route has an admin guard`);
      else ok(`${rel} ${h.method} is public (login/reset flow)`);
    }
    continue;
  }
  if (ACCOUNT[rel]) {
    for (const h of hs) {
      if (/requireAnyAdmin\(|adminSession\(/.test(h.body)) ok(`${rel} ${h.method} any signed-in admin`);
      else if (/requireAdmin\(/.test(h.body)) bad(`${rel} ${h.method}: still on the legacy Owner-only guard`);
      else bad(`${rel} ${h.method}: no admin guard`);
    }
    continue;
  }
  for (const h of hs) {
    const key = `${rel} ${h.method}`;
    seen.add(key);
    const first = h.body.indexOf('await ');
    const perms = [...h.body.matchAll(/requirePermission\(\s*req\s*,\s*'([^']+)'\s*\)/g)].map(m => m[1]);
    if (/requireAdmin\(/.test(h.body)) bad(`${key}: still uses the legacy Owner-only requireAdmin`);
    else if (!(key in DATA)) bad(`${key}: not in the approved mapping`);
    else if (perms.length !== 1) bad(`${key}: expected exactly one requirePermission, found ${perms.length}`);
    else if (!KNOWN.has(perms[0])) bad(`${key}: unknown permission '${perms[0]}'`);
    else if (perms[0] !== DATA[key]) bad(`${key}: uses '${perms[0]}', approved mapping says '${DATA[key]}'`);
    else if (h.body.indexOf('requirePermission') !== first + 6) bad(`${key}: the permission check is not the first step`);
    else ok(`${key} -> ${perms[0]}`);
  }
  if (!/import\s*\{[^}]*\brequirePermission\b[^}]*\}\s*from\s*'@\/lib\/store\.js'/s.test(src)) bad(`${rel}: requirePermission is not imported from store.js`);
}
// Stage 2b: disabled admins are blocked in login, forgot and reset; /me uses the any-admin guard.
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const has = (f, re, msg) => (re.test(read(f)) ? ok(msg) : bad(msg));
has('login/route.js', /role,\s*active/, 'login reads role and active');
has('login/route.js', /a\.active === false[\s\S]*This admin account has been disabled/, 'login rejects a disabled admin');
has('login/route.js', /adminOut\(a\)/, 'login returns the admin through adminOut (role + permissions)');
has('me/route.js', /requireAnyAdmin\(req, true\)/, 'me works for any signed-in admin and returns role + permissions');
has('forgot/route.js', /email = \$1 AND active = TRUE/, 'forgot skips disabled admins');
has('reset/route.js', /id = \$2 AND active = TRUE/, 'reset skips disabled admins');

// Stage 3a: first-admin script and admin helpers
const rootFile = f => fs.readFileSync(path.join(process.cwd(), f), 'utf8');
const ca = rootFile('scripts/create-admin.js'), ad = rootFile('lib/admins.js'), cr = read('admins/route.js');
(/'owner'/.test(ca) ? ok : bad)('create-admin sets the Owner role explicitly');
(/pg_advisory_xact_lock/.test(ca) ? ok : bad)('create-admin takes a lock so two instances cannot both create an Owner');
(!/\bUPDATE\s+admins\b/i.test(ca) ? ok : bad)('create-admin never updates an existing admin (no promotion)');
(/COUNT\(\*\)::int AS n FROM admins/.test(ca) && /rows\[0\]\.n > 0/.test(ca) ? ok : bad)('create-admin does nothing when any admin already exists');
(!/console\./.test(ad) && !/console\./.test(cr) ? ok : bad)('admin management code never logs (so passwords cannot leak into logs)');
(/pass\|secret\|token\|hash/.test(ad) ? ok : bad)('audit writer refuses password-like fields');
(!/password/i.test((ad.match(/export const ADMIN_COLS = [^\n]*/) || ['password'])[0]) && !/SELECT \*|RETURNING \*/.test(cr + ad) ? ok : bad)('admin routes never select or return the password hash');
(/assertActorIsOwner/.test(cr) && /writeAudit/.test(cr) ? ok : bad)('create re-checks the actor inside the transaction and writes the audit row');

// Stage 3b: change an admin, reset a password, last-Owner protection
const up = read('admins/[id]/route.js'), pwr = read('admins/[id]/password/route.js');
const all3b = up + pwr + ad;
(!/console\./.test(up) && !/console\./.test(pwr) ? ok : bad)('update and password-reset routes never log');
(/beginAdminChange\(client, actor\.id\)/.test(up) && /beginAdminChange\(client, actor\.id\)/.test(pwr) ? ok : bad)('both routes take the shared lock and re-check the actor inside the transaction');
(/pg_advisory_xact_lock/.test(ad) && /await assertActorIsOwner\(client, actorId\)/.test(ad) ? ok : bad)('beginAdminChange = advisory lock + Owner re-check');
(/lockActiveOwners\(client\)/.test(up) && /assertOwnerRemains\(client\)/.test(up) ? ok : bad)('update locks the Owner rows and refuses to leave zero active Owners');
(/COUNT\(\*\)::int AS n FROM admins WHERE role = 'owner' AND active = TRUE/.test(ad) && /n < 1/.test(ad) && /at least one active Owner/.test(ad) ? ok : bad)('the last-Owner count counts ACTIVE Owners and refuses below one');
(/id === actor\.id && \(roleChanged \|\| activeChanged\)/.test(up) ? ok : bad)('update refuses to change your own role or active status');
(/id === actor\.id/.test(pwr) ? ok : bad)('password reset refuses your own account');
(/roleChanged \|\| \(activeChanged && want\.active === false\)/.test(up) && /DELETE FROM sessions WHERE admin_id = \$1/.test(up) ? ok : bad)('a role change or disable ends that admin\'s sessions');
(/must_change = TRUE/.test(pwr) && /DELETE FROM sessions WHERE admin_id = \$1/.test(pwr) && /DELETE FROM resets WHERE account_id = \$1 AND kind = 'admin'/.test(pwr) ? ok : bad)('password reset forces a change, ends sessions and removes open reset links');
(/admin\.role_change/.test(up) && /admin\.disable/.test(up) && /admin\.enable/.test(up) && /admin\.rename/.test(up) && /admin\.password_reset/.test(pwr) ? ok : bad)('every change writes its audit action');
(!/\bDELETE\s+FROM\s+admins\b/i.test(all3b) && !/export const DELETE/.test(up + pwr + cr) ? ok : bad)('no route deletes admins (disable instead)');
(!/SELECT \*|RETURNING \*/.test(up + pwr) && !/password/i.test(JSON.stringify([...up.matchAll(/SELECT [^`]*FROM admins/g)].map(m => m[0]))) ? ok : bad)('update and reset routes never select or return the password hash');
(/const allowed = \['name', 'role', 'active'\];/.test(ad) ? ok : bad)('update only allows name, role and active (never email or password)');

// Stage 3c-1: read-only audit log
const au = read('audit/route.js');
const sqlOnly = au.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
(!/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/i.test(sqlOnly) ? ok : bad)('audit route contains no write SQL');
{
  const sql = (au.match(/AUDIT_SQL = `([^`]*)`/) || [, ''])[1];
  const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/gi)].map(m => m[1]);
  (/^SELECT\b/.test(sql) && tables.length === 1 && tables[0] === 'admin_audit' ? ok : bad)('audit route is one SELECT that reads only admin_audit');
}
(!/\$\{/.test(sqlOnly) ? ok : bad)('audit route never builds SQL from request values (no interpolation)');
(/\$1/.test(au) && /\$2/.test(au) && /\$3/.test(au) && /LIMIT \$4/.test(au) ? ok : bad)('audit route passes every value as a parameter');
(!/console\./.test(au) ? ok : bad)('audit route never logs');
(/cleanAuditQuery\(/.test(au) && /\.map\(auditOut\)/.test(au) ? ok : bad)('audit route validates the query and shapes entries through auditOut (redaction)');
(/AUDIT_DEFAULT_LIMIT = 50;/.test(ad) && /AUDIT_MAX_LIMIT = 200;/.test(ad) ? ok : bad)('audit paging: default 50, maximum 200');
(/export function redactDetail[\s\S]*redactDetail\(x, depth \+ 1\)/.test(ad) && /export function containsSecretKey[\s\S]*containsSecretKey\(v\[k\], depth \+ 1\)/.test(ad) ? ok : bad)('secret redaction and the write guard both recurse');
(/redactDetail\(r\.detail\)/.test(ad) && /containsSecretKey\(detail\)/.test(ad) ? ok : bad)('audit output is redacted and audit writes are guarded');
// The filter list must match the action names the routes really write.
{
  const walkAll = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkAll(path.join(d, e.name)) : e.name === 'route.js' ? [path.join(d, e.name)] : []);
  const written = new Set(walkAll(ROOT).flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/'(admin\.[a-z_]+)'/g)].map(m => m[1])));
  const m = ad.match(/export const AUDIT_ACTIONS = \[([^\]]*)\]/);
  const listed = new Set(m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]) : []);
  const same = written.size > 0 && written.size === listed.size && [...written].every(a => listed.has(a));
  (same ? ok : bad)(`audit action filter matches the actions the routes write (${[...written].sort().join(', ')})`);
}

for (const key of Object.keys(DATA)) if (!seen.has(key)) bad(`${key}: handler is missing`);

console.log(`\n${failed} failed, ${warned} warning(s)`);
process.exitCode = failed ? 1 : 0;
