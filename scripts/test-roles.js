/* LIVE end-to-end test of admin roles and admin management, through a LOCAL server, against a TEST database.

   It cannot tell whether a database is a test database. YOU confirm that (see README, "Test Neon").
   It cannot ask the server which database it uses. It signs in once, then looks for that session in the database
   named in .env.local. That sign-in already writes to whatever database the server is connected to.

   Usage:  node scripts/test-roles.js --check-target        (reads settings only; connects to nothing)
           node scripts/test-roles.js http://localhost:4000
   Env:    ROLES_TEST_CONFIRM=<test-host>/<dbname>   ROLES_TEST_PROD_HOST=<production-host>
           ROLES_TEST_EMAIL, ROLES_TEST_PASSWORD     (the test Owner; not needed for --check-target)
   It never prints a password, token or connection string. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROLES, PERMISSIONS } from '../lib/permissions.js';

class Stop extends Error {}
const need = (ok, msg) => { if (!ok) throw new Stop(msg); };

// The approved permissions, written out on purpose so a mistake in lib/permissions.js shows up.
const CATALOG = ['products.read', 'products.write', 'categories.read', 'categories.manage', 'uploads.write'];
const EXPECTED = {
  owner: [...CATALOG, 'orders.read', 'orders.write', 'customers.read', 'stats.read', 'admins.manage'],
  admin: [...CATALOG, 'orders.read', 'orders.write', 'customers.read', 'stats.read'],
  order_manager: ['orders.read', 'orders.write', 'products.read'],
  product_manager: CATALOG
};

// [method, path, permission, status when allowed, body]. Every write here is invalid or targets a missing record.
function matrix(missing) {
  return [
    ['GET', '/api/admin/products', 'products.read', 200],
    ['POST', '/api/admin/products', 'products.write', 400, {}],
    ['PUT', `/api/admin/products/${missing}`, 'products.write', 404, {}],
    ['DELETE', `/api/admin/products/${missing}`, 'products.write', 404],
    ['GET', '/api/admin/categories', 'categories.read', 200],
    ['POST', '/api/admin/categories', 'categories.manage', 400, {}],
    ['DELETE', '/api/admin/categories', 'categories.manage', 404, { name: missing }],
    ['POST', '/api/admin/uploads', 'uploads.write', 400, {}],
    ['GET', '/api/admin/orders', 'orders.read', 200],
    ['POST', '/api/admin/orders', 'orders.write', 400, {}],
    ['PATCH', `/api/admin/orders/${missing}`, 'orders.write', 400, {}],
    ['GET', '/api/admin/customers', 'customers.read', 200],
    ['GET', '/api/admin/stats', 'stats.read', 200],
    ['GET', '/api/admin/admins', 'admins.manage', 200],
    ['POST', '/api/admin/admins', 'admins.manage', 400, {}],
    ['PATCH', `/api/admin/admins/${missing}`, 'admins.manage', 400, {}],
    ['POST', `/api/admin/admins/${missing}/password`, 'admins.manage', 400, {}],
    ['GET', '/api/admin/audit', 'admins.manage', 200]
  ];
}

// Same parsing and precedence as loadEnv() in lib/config.js (.env.local, then .env).
function readEnvFiles(cwd) {
  const out = {};
  for (const name of ['.env.local', '.env']) {
    let text;
    try { text = fs.readFileSync(path.join(cwd, name), 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith('#') && out[m[1]] === undefined) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

// Neon's pooled and direct host names are the same database, so compare them as one.
const hostKey = h => {
  const parts = String(h).trim().toLowerCase().replace(/\.$/, '').split('.');
  parts[0] = parts[0].replace(/-pooler$/, '');
  return parts.at(-2) === 'neon' && parts.at(-1) === 'tech' ? parts[0] : parts.join('.');
};

export function checkTarget(env, cwd) {
  need(env.DATABASE_URL === undefined, 'DATABASE_URL is set in this shell. Unset it, here and in the server terminal.');
  for (const f of ['.env.development.local', '.env.development']) {
    need(!fs.existsSync(path.join(cwd, f)), `${f} exists, so "npm run dev" may use a different database. Move it away first.`);
  }
  const file = readEnvFiles(cwd);
  need(file.DATABASE_URL, 'No DATABASE_URL in .env.local or .env.');
  let url;
  try { url = new URL(file.DATABASE_URL); } catch { throw new Stop('DATABASE_URL is not a valid URL.'); }
  need(/^postgres(ql)?:$/.test(url.protocol), 'DATABASE_URL must start with postgresql://');
  need(!['host', 'hostaddr', 'port', 'dbname', 'database'].some(k => url.searchParams.has(k)),
    'DATABASE_URL overrides the host or database in its query string. Remove that.');
  const host = url.hostname.toLowerCase();
  const db = decodeURIComponent(url.pathname.slice(1));
  need(host && db, 'DATABASE_URL must include a host and a database name.');

  const prod = String(env.ROLES_TEST_PROD_HOST || '').trim();
  need(/^[A-Za-z0-9.-]+$/.test(prod) && prod.includes('.'), 'Set ROLES_TEST_PROD_HOST to your PRODUCTION database host name (host only).');
  need(hostKey(prod) !== hostKey(host), 'REFUSED: this is your production database host.');
  const target = `${host}/${db}`;
  need(env.ROLES_TEST_CONFIRM === target,
    `Database in .env.local: ${target}\nCheck in the Neon console that this is your TEST database, then set ROLES_TEST_CONFIRM to exactly that value.`);
  return { target, connectionString: file.DATABASE_URL, ssl: file.DATABASE_SSL ?? env.DATABASE_SSL };
}

export function checkBase(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Stop('Give the local server address, e.g. http://localhost:4000'); }
  need(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname) && !u.username && !u.password && u.pathname === '/' && !u.search,
    'Only http://localhost:<port> or http://127.0.0.1:<port> is allowed.');
  return u.origin;
}

function sessionOf(token) {
  for (const part of String(token).split('.')) {
    try { const p = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); if (p && p.sid && p.sub) return p; } catch { /* not the payload */ }
  }
  return null;
}

async function pgConnect({ connectionString, ssl }) {
  const { default: pg } = await import('pg');
  const local = /@(localhost|127\.0\.0\.1)/.test(connectionString);
  const useSsl = String(ssl ?? (local ? 'false' : 'true')).toLowerCase() !== 'false';
  const client = new pg.Client({ connectionString, ssl: useSsl ? { rejectUnauthorized: false } : false });
  await client.connect();
  return client;
}

export async function runRolesTest({ args, env, cwd, fetch: doFetch = fetch, connect = pgConnect, log = console.log }) {
  let total = 0, failed = 0, base, ownerToken, owner, before;
  const secrets = [];                       // every password and token seen, to prove the audit log holds none
  const temps = {};
  const runId = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const prefix = `roles-test-${runId}-`;

  const check = (name, ok, got) => {
    total++; if (!ok) failed++;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || got === undefined ? '' : `   (got ${got})`}`);
    return ok;
  };
  const call = async (method, url, token, body) => {
    const res = await doFetch(base + url, {
      method, redirect: 'error', signal: AbortSignal.timeout(60e3),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let json = {};
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  };
  const expect = async (name, status, ...request) => {
    const r = await call(...request);
    check(name, r.status === status, r.status);
    return r;
  };
  const newPassword = () => { const p = 'Rt!' + crypto.randomBytes(18).toString('base64url'); secrets.push(p); return p; };
  const signIn = async (who, status = 200, password = who.password) => {
    const r = await call('POST', '/api/admin/login', null, { email: who.email, password });
    check(`${who.key}: sign-in returns ${status}`, r.status === status, r.status);
    if (r.body.token) { secrets.push(r.body.token); who.token = r.body.token; }
    return r;
  };
  const choosePassword = async who => {
    const next = newPassword();
    const r = await expect(`${who.key}: can choose a new password`, 200, 'POST', '/api/admin/password', who.token, { current: who.password, password: next });
    if (r.status === 200) who.password = next;
  };
  const listAdmins = async () => {
    const r = await call('GET', '/api/admin/admins', ownerToken);
    need(r.status === 200 && Array.isArray(r.body.admins), `Could not list admins (status ${r.status}).`);
    return r.body.admins;
  };
  const patch = (name, status, who, body, token = ownerToken) => expect(name, status, 'PATCH', `/api/admin/admins/${who.id}`, token, body);

  try {
    const checkOnly = args.includes('--check-target');
    if (!checkOnly) base = checkBase(args[0]);
    const target = checkTarget(env, cwd);
    log(`Database (from .env.local): ${target.target}`);
    if (checkOnly) { log('Settings accepted. Nothing was contacted.'); return 0; }

    const email = String(env.ROLES_TEST_EMAIL || '').trim().toLowerCase();
    const password = String(env.ROLES_TEST_PASSWORD || '');
    need(email && password, 'Set ROLES_TEST_EMAIL and ROLES_TEST_PASSWORD to your TEST Owner.');
    for (const role of ROLES) {
      need(EXPECTED[role] && [...EXPECTED[role]].sort().join() === [...(PERMISSIONS[role] || [])].sort().join(),
        `lib/permissions.js differs from the approved table for role "${role}".`);
    }

    // Open our own connection first, so a missing package or bad string fails before anything is written.
    const dbc = await connect(target);
    let same = false;
    try {
      const r = await call('POST', '/api/admin/login', null, { email, password });
      need(r.status === 200 && r.body.token, `Owner sign-in failed (status ${r.status}).`);
      ownerToken = r.body.token; owner = { ...r.body.admin }; secrets.push(password, ownerToken);
      const s = sessionOf(ownerToken);
      need(s, 'Could not read the session id from the sign-in token.');
      owner.id = s.sub;
      await dbc.query('BEGIN READ ONLY');
      same = (await dbc.query('SELECT 1 FROM sessions WHERE id = $1 AND admin_id = $2', [s.sid, s.sub])).rows.length === 1;
      await dbc.query('ROLLBACK');
    } finally { await dbc.end(); }
    need(same, 'STOPPED: the server is NOT using the database in .env.local. Stop the server and check which database it is on.\n' +
      'The sign-in just made wrote to the server\'s database.');
    check('server and .env.local use the same database', true);
    need(owner.role === 'owner' && !owner.mustChange, 'The test account must be an active Owner with no pending password change.');
    before = (await listAdmins()).find(a => a.id === owner.id);
    need(before, 'The signed-in Owner is missing from the admin list.');

    log('\n-- temporary admins and permissions --');
    const missing = 'missing-' + runId;
    for (const role of ROLES) {
      const who = { key: role, email: `${prefix}${role}@example.invalid`.replace(/_/g, '-'), password: newPassword() };
      const r = await call('POST', '/api/admin/admins', ownerToken, { name: `Roles test ${role}`, email: who.email, role, password: who.password });
      need(r.status === 200 && r.body.admin, `Could not create the temporary ${role} (status ${r.status}).`);
      who.id = r.body.admin.id; temps[role] = who;

      const first = await signIn(who);
      check(`${role}: first sign-in requires a password change`, first.body.admin?.mustChange === true);
      for (const [method, url, , , body] of matrix(missing)) {
        await expect(`${role} before password change: ${method} ${url} -> 403`, 403, method, url, who.token, body);
      }
      await choosePassword(who);
      for (const [method, url, perm, ok, body] of matrix(missing)) {
        const status = EXPECTED[role].includes(perm) ? ok : 403;
        await expect(`${role}: ${method} ${url} -> ${status}`, status, method, url, who.token, body);
      }
    }

    log('\n-- admin management --');
    const { owner: o2, admin: adm, order_manager: om, product_manager: pm } = temps;
    await patch('rename -> 200', 200, adm, { name: 'Roles test renamed' });

    let old = om.token;
    await patch('role change -> 200', 200, om, { role: 'product_manager' });
    await expect('role change: old token -> 401', 401, 'GET', '/api/admin/me', old);
    const again = await signIn(om);
    check('role change: new sign-in has the new role', again.body.admin?.role === 'product_manager');

    old = pm.token;
    await patch('disable -> 200', 200, pm, { active: false });
    await expect('disable: old token -> 401', 401, 'GET', '/api/admin/me', old);
    await signIn(pm, 401);
    await patch('enable -> 200', 200, pm, { active: true });
    await signIn(pm);

    old = adm.token;
    const oldPassword = adm.password, temporary = newPassword();
    await expect('password reset -> 200', 200, 'POST', `/api/admin/admins/${adm.id}/password`, ownerToken, { password: temporary });
    await expect('password reset: old token -> 401', 401, 'GET', '/api/admin/me', old);
    await signIn(adm, 401, oldPassword);
    adm.password = temporary;
    const forced = await signIn(adm);
    check('password reset: forces a password change', forced.body.admin?.mustChange === true);
    await expect('password reset: data is blocked until changed', 403, 'GET', '/api/admin/stats', adm.token);
    await choosePassword(adm);
    await expect('password reset: data works after the change', 200, 'GET', '/api/admin/stats', adm.token);

    // Self-protection is tried with the TEMPORARY Owner, so your real Owner is never the target.
    await patch('self role change -> 409', 409, o2, { role: 'admin' }, o2.token);
    await patch('self disable -> 409', 409, o2, { active: false }, o2.token);
    await expect('self password reset -> 409', 409, 'POST', `/api/admin/admins/${o2.id}/password`, o2.token, { password: newPassword() });

    log('\n-- audit log --');
    for (const [who, actions] of [
      [adm, ['admin.create', 'admin.rename', 'admin.password_reset']],
      [om, ['admin.create', 'admin.role_change']],
      [pm, ['admin.create', 'admin.disable', 'admin.enable']]
    ]) {
      const r = await call('GET', `/api/admin/audit?target=${who.id}`, ownerToken);
      const entries = r.body.entries || [];
      check(`audit: ${who.key} history is complete and newest first`,
        r.status === 200 && entries.map(e => e.action).join() === [...actions].reverse().join(), r.status);
      check(`audit: ${who.key} entries name the right actor and target`,
        entries.length > 0 && entries.every(e => e.actor?.id === owner.id && e.target?.id === who.id));
    }
    const all = await call('GET', '/api/admin/audit?limit=200', ownerToken);
    const text = JSON.stringify(all.body);
    check('audit: no password or token from this run appears', all.status === 200 && !secrets.some(s => text.includes(s)), all.status);
  } catch (e) {
    failed++;
    let msg = e instanceof Stop ? e.message : `Unexpected error: ${e.message}`;
    for (const s of [...secrets, env.ROLES_TEST_PASSWORD].filter(Boolean)) msg = msg.split(s).join('[hidden]');
    log(msg.replace(/postgres(ql)?:\/\/\S+/g, '[hidden]'));
  } finally {
    if (before) {
      log('\n-- cleanup --');
      try {
        // Match by this run's email prefix too, in case a create succeeded but its reply was lost.
        const mine = a => a.email.startsWith(prefix);
        for (const a of (await listAdmins()).filter(a => mine(a) && a.active)) await patch('disable temporary admin', 200, a, { active: false });
        const after = await listAdmins();
        check('all temporary admins from this run are disabled', after.filter(mine).every(a => !a.active));
        const now = after.find(a => a.id === owner.id);
        check('your Owner is unchanged', !!now && ['name', 'email', 'role', 'active'].every(k => now[k] === before[k]));
      } catch {
        failed++;
        log(`CLEANUP FAILED. Disable admins whose email starts with "${prefix}" yourself.`);
      }
    }
    if (ownerToken) await call('POST', '/api/admin/logout', ownerToken).catch(() => {});
  }
  log(failed ? `\n${failed} problem(s), ${total} checks run.` : `\nAll ${total} checks passed.`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runRolesTest({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() });
}
