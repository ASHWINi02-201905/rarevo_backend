/* Offline behaviour test of admin login, /me, logout, password, forgot, reset and the role guards.
   Runs the REAL route files against an in-memory fake database. It never connects to Neon or any network.
   Usage: node scripts/test-admin-auth.js */
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.JWT_SECRET = 'offline-test-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), 'rarevo-offline-test');
process.env.DATABASE_URL = 'postgresql://offline-test@localhost/never-used'; // pg is replaced by a stand-in, so nothing connects
delete process.env.SMTP_HOST;
register('./test-support/loader.mjs', import.meta.url);

/* ---------- in-memory fake database ---------- */
const db = { admins: [], sessions: [], resets: [] };
const norm = s => s.replace(/\s+/g, ' ').trim();
const adminRow = a => ({ id: a.id, name: a.name, email: a.email, password: a.password, mustChange: a.must_change, must_change: a.must_change, role: a.role, active: a.active, createdAt: a.created_at, created_at: a.created_at });

globalThis.__fakeDb = {
  async query(sqlRaw, p = []) {
    const sql = norm(sqlRaw);
    const rows = r => ({ rows: r, rowCount: r.length });
    let m;
    if (/^SELECT id, name, email, password, must_change AS "mustChange", role, active, created_at AS "createdAt" FROM admins WHERE email = \$1/.test(sql))
      return rows(db.admins.filter(a => a.email === p[0]).map(adminRow));
    if (/^SELECT id, name, email FROM admins WHERE email = \$1/.test(sql)) {
      const needActive = /AND active = TRUE/.test(sql);
      return rows(db.admins.filter(a => a.email === p[0] && (!needActive || a.active)).map(a => ({ id: a.id, name: a.name, email: a.email })));
    }
    if (/^DELETE FROM sessions WHERE exp <= \$1/.test(sql)) { db.sessions = db.sessions.filter(s => s.exp > p[0]); return rows([]); }
    if (/^INSERT INTO sessions/.test(sql)) { db.sessions.push({ id: p[0], admin_id: p[1], created_at: p[2], exp: p[3] }); return rows([]); }
    if (/^DELETE FROM sessions WHERE id = \$1/.test(sql)) { db.sessions = db.sessions.filter(s => s.id !== p[0]); return rows([]); }
    if (/^DELETE FROM sessions WHERE admin_id = \$1 AND id <> \$2/.test(sql)) { db.sessions = db.sessions.filter(s => !(s.admin_id === p[0] && s.id !== p[1])); return rows([]); }
    if (/^DELETE FROM sessions WHERE admin_id = \$1/.test(sql)) { db.sessions = db.sessions.filter(s => s.admin_id !== p[0]); return rows([]); }
    if (/FROM sessions s JOIN admins a ON a.id = s.admin_id/.test(sql)) {
      const s = db.sessions.find(x => x.id === p[0] && x.exp > p[1]); const a = s && db.admins.find(x => x.id === s.admin_id);
      return rows(a ? [{ session_id: s.id, admin_id: s.admin_id, session_created_at: s.created_at, exp: s.exp, id: a.id, name: a.name, email: a.email, password: a.password, must_change: a.must_change, role: a.role, active: a.active, created_at: a.created_at }] : []);
    }
    if (/^UPDATE admins SET password = \$1, must_change = false WHERE id = \$2/.test(sql)) {
      const needActive = /AND active = TRUE/.test(sql);
      const a = db.admins.find(x => x.id === p[1] && (!needActive || x.active));
      if (a) { a.password = p[0]; a.must_change = false; }
      return rows(a ? [{ id: a.id }] : []);
    }
    if (/^DELETE FROM resets WHERE exp <= \$1$/.test(sql)) { db.resets = db.resets.filter(r => r.exp > p[0]); return rows([]); }
    if (/^DELETE FROM resets WHERE account_id = \$1 AND kind = \$2/.test(sql)) { db.resets = db.resets.filter(r => !(r.account_id === p[0] && r.kind === p[1])); return rows([]); }
    if (/^INSERT INTO resets/.test(sql)) { db.resets.push({ hash: p[0], kind: p[1], account_id: p[2], exp: p[3] }); return rows([]); }
    if (/^DELETE FROM resets WHERE hash = \$1 AND kind = \$2 AND exp > \$3 RETURNING/.test(sql)) {
      const hit = db.resets.filter(r => r.hash === p[0] && r.kind === p[1] && r.exp > p[2]);
      db.resets = db.resets.filter(r => !hit.includes(r)); return rows(hit);
    }
    if (/AS products,/.test(sql) && /AS revenue/.test(sql)) return rows([{ products: 1, orders: 2, customers: 3, revenue: 4 }]);
    throw new Error('Offline test did not expect this SQL: ' + sql.slice(0, 120));
  }
};

/* ---------- load the real code ---------- */
const auth = await import('../lib/auth.js');
const store = await import('../lib/store.js');
const { PERMISSIONS, ROLES, ROLE_LABELS } = await import('../lib/permissions.js');
const R = async p => (await import('../app/api/admin/' + p + '/route.js'));
const login = (await R('login')).POST, me = (await R('me')).GET, logout = (await R('logout')).POST, password = (await R('password')).POST;
const forgot = (await R('forgot')).POST, reset = (await R('reset')).POST;

/* ---------- helpers ---------- */
let failed = 0, n = 0;
const check = (name, ok, extra) => { n++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + (extra || ''))); if (!ok) failed++; };
let ipN = 0;
const req = (method, body, token) => new Request('http://offline.test/x', {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.' + (++ipN), ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const call = async (h, r, params) => h(r, params ? { params: Promise.resolve(params) } : undefined);
const PW = 'GoodPassword#1';
let idN = 0;
function addAdmin(role, o = {}) {
  const a = { id: 'a' + (++idN), name: role + ' person', email: `${role}${idN}@test.local`, password: auth.hashPassword(PW), must_change: false, role, active: true, created_at: Date.now(), ...o };
  db.admins.push(a); return a;
}
function sessionFor(a) {
  const s = { id: crypto.randomBytes(8).toString('hex'), admin_id: a.id, created_at: Date.now(), exp: Date.now() + 3600e3 };
  db.sessions.push(s); return auth.makeToken({ sub: a.id, role: 'admin', sid: s.id }, 3600);
}
const quiet = async fn => { const log = console.log, out = []; console.log = (...a) => out.push(a.join(' ')); try { return [await fn(), out.join('\n')]; } finally { console.log = log; } };

/* ---------- LOGIN ---------- */
{
  const owner = addAdmin('owner');
  let r = await call(login, req('POST', { email: owner.email, password: PW }));
  check('login: correct owner password -> 200 with token', r.status === 200 && typeof r.body.token === 'string');
  check('login: response keeps the old fields (token, admin.name/email/mustChange)', r.body.admin && r.body.admin.name && r.body.admin.email === owner.email && r.body.admin.mustChange === false);
  check('login: response now includes role, roleLabel, permissions', r.body.admin.role === 'owner' && r.body.admin.roleLabel === 'Owner' && JSON.stringify(r.body.admin.permissions) === JSON.stringify(PERMISSIONS.owner));
  check('login: a session row was created', db.sessions.some(s => s.admin_id === owner.id));
  check('login: password hash is never returned', !JSON.stringify(r.body).includes('password'));

  r = await call(login, req('POST', { email: owner.email, password: 'wrong-password' }));
  check('login: wrong password -> 401 generic message', r.status === 401 && r.body.error === 'Incorrect admin ID or password.');
  r = await call(login, req('POST', { email: 'nobody@test.local', password: PW }));
  check('login: unknown email -> same 401 generic message', r.status === 401 && r.body.error === 'Incorrect admin ID or password.');

  const off = addAdmin('admin', { active: false });
  const before = db.sessions.length;
  r = await call(login, req('POST', { email: off.email, password: PW }));
  check('login: disabled admin + correct password -> 401 "disabled" message', r.status === 401 && r.body.error === 'This admin account has been disabled.');
  check('login: disabled admin gets NO session', db.sessions.length === before);
  r = await call(login, req('POST', { email: off.email, password: 'wrong-password' }));
  check('login: disabled admin + wrong password -> generic message (does not reveal the account)', r.status === 401 && r.body.error === 'Incorrect admin ID or password.');

  for (const role of ROLES) {
    const a = addAdmin(role);
    r = await call(login, req('POST', { email: a.email, password: PW }));
    check(`login: ${role} can sign in and gets the right permissions`, r.status === 200 && r.body.admin.role === role && JSON.stringify(r.body.admin.permissions) === JSON.stringify(PERMISSIONS[role]));
  }
}

/* ---------- /me ---------- */
{
  for (const role of ROLES) {
    const a = addAdmin(role), t = sessionFor(a);
    const r = await call(me, req('GET', undefined, t));
    check(`me: ${role} -> 200 with role, label and permissions`, r.status === 200 && r.body.admin.role === role && r.body.admin.roleLabel === ROLE_LABELS[role] && JSON.stringify(r.body.admin.permissions) === JSON.stringify(PERMISSIONS[role]));
  }
  let r = await call(me, req('GET'));
  check('me: no token -> 401', r.status === 401);
  const dis = addAdmin('product_manager'), t = sessionFor(dis); dis.active = false;
  r = await call(me, req('GET', undefined, t));
  check('me: admin disabled while signed in -> 401', r.status === 401 && /disabled/.test(r.body.error));
  check('me: that admin\'s sessions are removed', !db.sessions.some(s => s.admin_id === dis.id));
  const first = addAdmin('order_manager', { must_change: true }), t2 = sessionFor(first);
  r = await call(me, req('GET', undefined, t2));
  check('me: works even when a password change is still required', r.status === 200 && r.body.admin.mustChange === true);
}

/* ---------- LOGOUT and OWN PASSWORD: every role ---------- */
for (const role of ROLES) {
  const a = addAdmin(role), t = sessionFor(a), t2 = sessionFor(a);
  let r = await call(password, req('POST', { current: PW, password: 'BrandNewPass#9' }, t));
  check(`password: ${role} can change their own password`, r.status === 200 && auth.checkPassword('BrandNewPass#9', a.password));
  check(`password: ${role} other sessions are signed out, current one stays`, db.sessions.filter(s => s.admin_id === a.id).length === 1);
  r = await call(logout, req('POST', undefined, t));
  check(`logout: ${role} can sign out`, r.status === 200 && !db.sessions.some(s => s.admin_id === a.id));
}

/* ---------- FORGOT ---------- */
{
  const sent = 'If that email is registered, a reset link is on its way.';
  const act = addAdmin('admin');
  let [r, out] = await quiet(() => call(forgot, req('POST', { email: act.email })));
  check('forgot: active admin -> reset email produced', r.status === 200 && /Reset your RAREVO password/.test(out) && db.resets.some(x => x.account_id === act.id));
  check('forgot: response message unchanged', r.body.ok === true && r.body.message.startsWith(sent));
  const off = addAdmin('admin', { active: false });
  [r, out] = await quiet(() => call(forgot, req('POST', { email: off.email })));
  check('forgot: disabled admin -> NO email and NO reset record', !/Reset your RAREVO/.test(out) && !db.resets.some(x => x.account_id === off.id));
  check('forgot: disabled admin gets the same response (nothing revealed)', r.status === 200 && r.body.message.startsWith(sent));
  [r, out] = await quiet(() => call(forgot, req('POST', { email: 'ghost@test.local' })));
  check('forgot: unknown email gets the same response', r.status === 200 && r.body.message.startsWith(sent));
}

/* ---------- RESET ---------- */
{
  const mk = async a => { let tok; await quiet(() => store.startReset('admin', a, t => (tok = t))); return tok; };
  const act = addAdmin('order_manager'); sessionFor(act);
  let tok = await mk(act);
  let r = await call(reset, req('POST', { token: tok, password: 'ResetPass#42' }));
  check('reset: active admin with a valid link -> password changed', r.status === 200 && auth.checkPassword('ResetPass#42', act.password));
  check('reset: all that admin\'s sessions are signed out', !db.sessions.some(s => s.admin_id === act.id));
  r = await call(reset, req('POST', { token: tok, password: 'ResetPass#43' }));
  check('reset: the same link cannot be used twice', r.status === 400);

  const off = addAdmin('admin', { active: false }); const oldHash = off.password;
  tok = await mk(off);
  r = await call(reset, req('POST', { token: tok, password: 'ResetPass#44' }));
  check('reset: disabled admin with a valid link -> 400, same message as an invalid link', r.status === 400 && /invalid or has expired/.test(r.body.error));
  check('reset: disabled admin\'s password is NOT changed', off.password === oldHash);
  r = await call(reset, req('POST', { token: 'not-a-real-token', password: 'ResetPass#45' }));
  check('reset: invalid link -> 400', r.status === 400 && /invalid or has expired/.test(r.body.error));
}

/* ---------- ROLE GUARDS ---------- */
{
  for (const role of ROLES) for (const perm of Object.values(PERMISSIONS).flat().filter((v, i, x) => x.indexOf(v) === i)) {
    const a = addAdmin(role), t = sessionFor(a);
    let allowed = true; try { await store.requirePermission(req('GET', undefined, t), perm); } catch (e) { allowed = false; if (e.status !== 403) allowed = 'wrong:' + e.status; }
    check(`guard: ${role} ${PERMISSIONS[role].includes(perm) ? 'passes' : 'is refused'} ${perm}`, allowed === PERMISSIONS[role].includes(perm), String(allowed));
  }
  for (const role of ROLES) {
    const a = addAdmin(role), t = sessionFor(a); let ok = true;
    try { await store.requireAdmin(req('GET', undefined, t)); } catch (e) { ok = false; }
    check(`legacy requireAdmin: ${role} ${role === 'owner' ? 'passes' : 'is refused'} (fails closed)`, ok === (role === 'owner'));
  }
  const pm = sessionFor(addAdmin('product_manager')), om = sessionFor(addAdmin('order_manager')), ad = sessionFor(addAdmin('admin'));
  let r = await call((await R('orders')).GET, req('GET', undefined, pm));
  check('route: product_manager GET /admin/orders -> 403', r.status === 403 && r.body.error === 'You do not have permission to do that.');
  r = await call((await R('products')).POST, req('POST', { name: 'x' }, om));
  check('route: order_manager POST /admin/products -> 403', r.status === 403);
  r = await call((await R('customers')).GET, req('GET', undefined, om));
  check('route: order_manager GET /admin/customers -> 403', r.status === 403);
  r = await call((await R('stats')).GET, req('GET', undefined, pm));
  check('route: product_manager GET /admin/stats -> 403', r.status === 403);
  r = await call((await R('stats')).GET, req('GET', undefined, ad));
  check('route: admin GET /admin/stats -> 200', r.status === 200 && r.body.products === 1);
  r = await call((await R('uploads')).POST, req('POST', { data: 'x' }, om));
  check('route: order_manager POST /admin/uploads -> 403', r.status === 403);
  r = await call((await R('orders/[id]')).PATCH, req('PATCH', { status: 'shipped' }, pm), { id: 'x' });
  check('route: product_manager PATCH /admin/orders/[id] -> 403', r.status === 403);
}

console.log(failed ? `\n${failed} of ${n} check(s) FAILED` : `\nAll ${n} checks passed.`);
process.exitCode = failed ? 1 : 0;
