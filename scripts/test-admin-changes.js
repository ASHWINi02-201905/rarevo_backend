/* Offline test of Owner-only admin changes (Stage 3b): update role / name / active, reset another admin's temporary
   password, and the last-Owner protections. Runs the REAL route files against an in-memory fake database.
   No network, no Neon.   Usage: node scripts/test-admin-changes.js */
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.JWT_SECRET = 'offline-test-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), 'rarevo-offline-test');
process.env.DATABASE_URL = 'postgresql://offline-test@localhost/never-used'; // pg is replaced by a stand-in, so nothing connects
delete process.env.SMTP_HOST;
register('./test-support/loader.mjs', import.meta.url);

const { createFakeDb } = await import('./test-support/fake-db.mjs');
const fake = createFakeDb(); const { db, hooks } = fake;
globalThis.__fakeDb = fake.api;

const auth = await import('../lib/auth.js');
const { PERMISSIONS, ROLES, ROLE_LABELS } = await import('../lib/permissions.js');
const patchRoute = (await import('../app/api/admin/admins/[id]/route.js')).PATCH;
const pwRoute = (await import('../app/api/admin/admins/[id]/password/route.js')).POST;
const listRoute = (await import('../app/api/admin/admins/route.js')).GET;
const login = (await import('../app/api/admin/login/route.js')).POST;
const me = (await import('../app/api/admin/me/route.js')).GET;
const stats = (await import('../app/api/admin/stats/route.js')).GET;
const changePw = (await import('../app/api/admin/password/route.js')).POST;

let failed = 0, n = 0;
const check = (name, ok, extra) => { n++; (console._log || console.log)((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + (extra || ''))); if (!ok) failed++; };
let ipN = 0;
const req = (method, body, token, raw) => new Request('http://offline.test/x', {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.2.0.' + (++ipN), ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body)
});
const PW = 'GoodPassword#1';
const TEMP = 'Temp#Reset2026!x';
let idN = 0;
function addAdmin(role, o = {}) {
  const a = { id: 'a' + (++idN), name: role + ' person', email: `${role}${idN}@test.local`, password: auth.hashPassword(PW), must_change: false, role, active: true, created_at: 1000 + idN, ...o };
  db.admins.push(a); return a;
}
function sessionFor(a) {
  const s = { id: crypto.randomBytes(8).toString('hex'), admin_id: a.id, created_at: Date.now(), exp: Date.now() + 3600e3 };
  db.sessions.push(s); return auth.makeToken({ sub: a.id, role: 'admin', sid: s.id }, 3600);
}
const logs = [];
for (const k of ['log', 'info', 'warn', 'error']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); }; console['_' + k] = orig; }
const loud = (...a) => console._log(...a);
const done = () => (console.log = console._log, console.error = console._error, console.warn = console._warn, console.info = console._info);
const snapshot = () => JSON.stringify({ a: db.admins.map(x => ({ ...x })), au: db.audit, s: db.sessions, r: db.resets });
const patch = (id, body, tok, raw) => patchRoute(req('PATCH', body, tok, raw), { params: Promise.resolve({ id }) });
const reset = (id, body, tok, raw) => pwRoute(req('POST', body, tok, raw), { params: Promise.resolve({ id }) });
const auditSince = k => db.audit.slice(k);

/* ---------- setup ---------- */
const o1 = addAdmin('owner'), o1t = sessionFor(o1);
const o2 = addAdmin('owner');
const adm = addAdmin('admin'), om = addAdmin('order_manager'), pm = addAdmin('product_manager');

/* ================= PATCH: role change ================= */
{
  const omTok = sessionFor(om); const omTok2 = sessionFor(om); const k = db.audit.length;
  hooks.queries.length = 0;
  let r = await patch(om.id, { role: 'product_manager' }, o1t);
  check('role change: Owner -> 200 with the updated admin', r.status === 200 && r.body.admin.id === om.id && r.body.admin.role === 'product_manager' && r.body.admin.roleLabel === ROLE_LABELS.product_manager);
  check('role change: stored role changed', om.role === 'product_manager');
  check('role change: response has no password or hash', !/password/i.test(JSON.stringify(r.body)) && !JSON.stringify(r.body).includes(om.password));
  check('role change: ALL of that admin\'s sessions were ended', !db.sessions.some(s => s.admin_id === om.id));
  check('role change: the old token now gets 401', (await me(req('GET', undefined, omTok))).status === 401 && (await me(req('GET', undefined, omTok2))).status === 401);
  const au = auditSince(k);
  check('role change: exactly one audit row admin.role_change with from/to, actor and target', au.length === 1 && au[0].action === 'admin.role_change' && au[0].detail.from === 'order_manager' && au[0].detail.to === 'product_manager' && au[0].actor_id === o1.id && au[0].actor_email === o1.email && au[0].target_id === om.id && au[0].target_email === om.email);
  const q = hooks.queries; const iLock = q.indexOf('SELECT pg_advisory_xact_lock($1)'), iActor = q.findIndex(x => /FOR SHARE$/.test(x)), iUpd = q.findIndex(x => /^UPDATE admins SET name/.test(x)), iCnt = q.findIndex(x => /^SELECT COUNT/.test(x));
  check('role change: shared lock first, then Owner re-check, then the update, then the Owner count', iLock >= 0 && iLock < iActor && iActor < iUpd && iUpd < iCnt);
  check('role change: the owner rows were locked before the update', q.findIndex(x => /role = 'owner' AND active = TRUE ORDER BY id FOR UPDATE$/.test(x)) > 0 && q.findIndex(x => /ORDER BY id FOR UPDATE$/.test(x)) < iUpd);
  r = await login(req('POST', { email: om.email, password: PW }));
  check('role change: signing in again gives the new role and permissions', r.status === 200 && r.body.admin.role === 'product_manager' && r.body.admin.permissions.includes('products.write') && !r.body.admin.permissions.includes('orders.write'));
}
for (const from of ROLES) for (const to of ROLES) {
  if (from === to) continue;
  const t = addAdmin(from); const keep = addAdmin('owner'); keep.active = true;
  const r = await patch(t.id, { role: to }, o1t);
  if (!(r.status === 200 && t.role === to)) check(`role ${from} -> ${to}: allowed`, false, JSON.stringify(r));
}
check('role change: every role can be changed into every other role', true);

/* ================= PATCH: disable / enable ================= */
{
  const tok = sessionFor(adm); sessionFor(adm); const k = db.audit.length;
  let r = await patch(adm.id, { active: false }, o1t);
  check('disable: 200 and the account is inactive', r.status === 200 && r.body.admin.active === false && adm.active === false);
  check('disable: every session ended', !db.sessions.some(s => s.admin_id === adm.id));
  check('disable: the old token gets 401', (await me(req('GET', undefined, tok))).status === 401);
  const au = auditSince(k);
  check('disable: one audit row admin.disable', au.length === 1 && au[0].action === 'admin.disable' && au[0].target_id === adm.id && au[0].actor_id === o1.id);
  r = await login(req('POST', { email: adm.email, password: PW }));
  check('disable: signing in is refused (401, disabled message)', r.status === 401 && /disabled/i.test(r.body.error) && !db.sessions.some(s => s.admin_id === adm.id));
  r = await listRoute(req('GET', undefined, o1t));
  check('disable: the list still shows the account, as inactive', r.body.admins.some(a => a.id === adm.id && a.active === false));
  const k2 = db.audit.length;
  r = await patch(adm.id, { active: true }, o1t);
  check('enable: 200 and active again', r.status === 200 && r.body.admin.active === true && adm.active === true);
  check('enable: one audit row admin.enable', auditSince(k2).length === 1 && auditSince(k2)[0].action === 'admin.enable');
  r = await login(req('POST', { email: adm.email, password: PW }));
  check('enable: the admin can sign in again', r.status === 200 && r.body.admin.role === 'admin');
}

/* ================= PATCH: rename, combined, no-op ================= */
{
  const t = addAdmin('order_manager'), tok = sessionFor(t); let k = db.audit.length;
  let r = await patch(t.id, { name: '   Renamed Person  ' }, o1t);
  check('rename: 200, name trimmed', r.status === 200 && r.body.admin.name === 'Renamed Person' && t.name === 'Renamed Person');
  check('rename: audit row admin.rename with from/to', auditSince(k).length === 1 && auditSince(k)[0].action === 'admin.rename' && auditSince(k)[0].detail.to === 'Renamed Person' && /order_manager person/.test(auditSince(k)[0].detail.from));
  check('rename: sessions are NOT ended', (await me(req('GET', undefined, tok))).status === 200);

  const t2 = addAdmin('admin'); sessionFor(t2); k = db.audit.length;
  r = await patch(t2.id, { name: 'Combo', role: 'order_manager', active: false }, o1t);
  check('combined change: 200 and all three applied', r.status === 200 && t2.name === 'Combo' && t2.role === 'order_manager' && t2.active === false);
  check('combined change: one audit row per change, in order', auditSince(k).map(a => a.action).join() === 'admin.role_change,admin.disable,admin.rename');

  const t3 = addAdmin('admin'), tok3 = sessionFor(t3); const snap = snapshot();
  r = await patch(t3.id, { name: t3.name, role: 'admin', active: true }, o1t);
  check('no-op: same values -> 200, nothing changed, no audit row, sessions kept', r.status === 200 && snapshot() === snap && (await me(req('GET', undefined, tok3))).status === 200);
}

/* ================= PATCH: validation ================= */
{
  const t = addAdmin('admin');
  const bad = [
    ['empty body', {}], ['email cannot be changed', { email: 'x@test.local' }], ['password cannot be sent here', { password: 'Abcdefgh#1' }],
    ['unknown field', { role: 'admin', isOwner: true }], ['email together with a valid change', { email: 'x@test.local', name: 'New Name' }], ['password together with a valid change', { password: 'Abcdefgh#1', role: 'admin' }], ['unknown role', { role: 'superadmin' }], ['role wrong case', { role: 'Owner' }],
    ['role not text', { role: 5 }], ['active as text', { active: 'false' }], ['active as number', { active: 0 }], ['active null', { active: null }],
    ['blank name', { name: '   ' }], ['name not text', { name: 12 }]
  ];
  for (const [label, body] of bad) { const s = snapshot(); const r = await patch(t.id, body, o1t); check(`update: ${label} -> 400, nothing saved`, r.status === 400 && snapshot() === s, JSON.stringify(r)); }
  let s = snapshot(); let r = await patch(t.id, undefined, o1t, '{bad json');
  check('update: invalid JSON -> 400', r.status === 400 && snapshot() === s);
  r = await patch(t.id, undefined, o1t, 'null'); check('update: JSON null -> 400', r.status === 400);
  r = await patch(t.id, undefined, o1t, '[1]'); check('update: JSON list -> 400', r.status === 400);
  for (const badId of ['a b', 'x'.repeat(101), '..%2f', "a'b", 'a;b']) { s = snapshot(); r = await patch(badId, { role: 'admin' }, o1t); check(`update: invalid id ${JSON.stringify(badId.slice(0, 12))} -> 400`, r.status === 400 && snapshot() === s); }
  s = snapshot(); r = await patch('a99999', { role: 'admin' }, o1t);
  check('update: unknown id -> 404, nothing saved', r.status === 404 && snapshot() === s);
}

/* ================= PATCH: who may call it ================= */
{
  const t = addAdmin('admin');
  for (const role of ['admin', 'order_manager', 'product_manager']) {
    const tok = sessionFor(addAdmin(role)); const s = snapshot(); const r = await patch(t.id, { role: 'owner' }, tok);
    check(`update: ${role} -> 403 and nothing saved`, r.status === 403 && r.body.error === 'You do not have permission to do that.' && snapshot() === s);
  }
  let r = await patch(t.id, { role: 'owner' }); check('update: not signed in -> 401', r.status === 401);
  const mc = addAdmin('owner', { must_change: true }); let s = snapshot();
  r = await patch(t.id, { role: 'owner' }, sessionFor(mc)); check('update: an Owner who must still change their password -> 403', r.status === 403 && t.role === 'admin');
  const dis = addAdmin('owner'), dt = sessionFor(dis); dis.active = false;
  r = await patch(t.id, { role: 'owner' }, dt); check('update: a disabled Owner -> 401', r.status === 401 && t.role === 'admin');
  // actor demoted after passing the first permission check, before the transaction
  const o3 = addAdmin('owner'), t3 = sessionFor(o3); s = snapshot();
  hooks.onActorCheck = () => { o3.role = 'admin'; hooks.onActorCheck = null; };
  const before = JSON.stringify(db.admins.find(a => a.id === t.id));
  r = await patch(t.id, { role: 'order_manager' }, t3);
  check('update: actor demoted at the last moment -> 403, nothing changed, no audit row', r.status === 403 && JSON.stringify(db.admins.find(a => a.id === t.id)) === before && !db.audit.some(a => a.actor_id === o3.id));
}

/* ================= PATCH: self-protection and last Owner ================= */
{
  // fresh world with exactly two active Owners
  db.admins.length = 0; db.audit.length = 0; db.sessions.length = 0;
  const A = addAdmin('owner'), At = sessionFor(A), B = addAdmin('owner'), Bt = sessionFor(B); const member = addAdmin('admin');
  let s = snapshot(), r = await patch(A.id, { role: 'admin' }, At);
  check('self: an Owner cannot demote themselves (409)', r.status === 409 && A.role === 'owner' && snapshot() === s);
  r = await patch(A.id, { active: false }, At);
  check('self: an Owner cannot disable themselves (409)', r.status === 409 && A.active === true && snapshot() === s);
  r = await patch(A.id, { role: 'admin', active: false, name: 'Sneaky' }, At);
  check('self: a mixed change that includes role/active is refused as a whole', r.status === 409 && A.name !== 'Sneaky' && snapshot() === s);
  r = await patch(A.id, { role: 'owner', active: true }, At);
  check('self: sending your own current role/active is harmless (no change)', r.status === 200 && snapshot() === s);
  r = await patch(A.id, { name: 'Owner One' }, At);
  check('self: renaming yourself is allowed', r.status === 200 && A.name === 'Owner One');

  r = await patch(B.id, { role: 'admin' }, At);
  check('last Owner: demoting the OTHER Owner is fine while you remain an Owner', r.status === 200 && B.role === 'admin' && A.role === 'owner');
  check('last Owner: the demoted Owner\'s old token is dead (401)', (await me(req('GET', undefined, Bt))).status === 401);
  const B2t = sessionFor(B);   // even if a session is forced back, the role is read from the database
  r = await patch(A.id, { name: 'x' }, B2t);
  check('last Owner: the demoted Owner can no longer manage admins (403)', r.status === 403 && A.role === 'owner' && A.name === 'Owner One');
  r = await patch(B.id, { role: 'owner' }, At);
  check('last Owner: an Owner can promote someone to Owner', r.status === 200 && B.role === 'owner');
  r = await patch(B.id, { active: false }, At);
  check('last Owner: disabling the other Owner is fine while you remain active', r.status === 200 && B.active === false && A.active === true);
  r = await patch(member.id, { role: 'owner' }, At);
  check('last Owner: promoting an Admin to Owner works', r.status === 200 && member.role === 'owner');

  // Defence in depth: if the actor somehow stopped being an Owner during the change, the count check rolls everything back.
  const C = addAdmin('owner'), Ct = sessionFor(C); const tgt = addAdmin('owner'); const tgtTok = sessionFor(tgt);
  for (const x of db.admins) if (x.id !== C.id && x.id !== tgt.id && x.role === 'owner') x.active = false;
  s = snapshot();
  hooks.afterAdminUpdate = () => { C.role = 'admin'; hooks.afterAdminUpdate = null; };
  r = await patch(tgt.id, { role: 'admin' }, Ct);
  check('last Owner: if no active Owner would remain -> 409 "at least one active Owner"', r.status === 409 && /at least one active Owner/.test(r.body.error));
  check('last Owner: ...and EVERYTHING is rolled back (roles, sessions, audit)', snapshot() === s && tgt.role === 'owner' && db.sessions.some(x => x.admin_id === tgt.id));
  void tgtTok;
}

/* ================= PATCH: all-or-nothing ================= */
{
  const t = addAdmin('order_manager'), tok = sessionFor(t);
  const actorTok = sessionFor(db.admins.find(a => a.role === 'owner' && a.active));
  const s = snapshot();
  hooks.failAuditInsert = true;
  const r = await patch(t.id, { role: 'admin', name: 'Half Done' }, actorTok);
  hooks.failAuditInsert = false;
  check('update: if the audit row cannot be written, the change is NOT saved and sessions stay', r.status === 500 && snapshot() === s && t.role === 'order_manager' && (await me(req('GET', undefined, tok))).status === 200);
}

/* ================= RESET PASSWORD ================= */
db.admins.length = 0; db.audit.length = 0; db.sessions.length = 0; db.resets.length = 0;
const O = addAdmin('owner'), Ot = sessionFor(O);
{
  const t = addAdmin('order_manager'); const tok = sessionFor(t); sessionFor(t);
  db.resets.push({ hash: 'h1', kind: 'admin', account_id: t.id, exp: Date.now() + 1e6 }, { hash: 'h2', kind: 'user', account_id: t.id, exp: Date.now() + 1e6 });
  logs.length = 0; hooks.queries.length = 0; const k = db.audit.length;
  let r = await reset(t.id, { password: TEMP }, Ot);
  check('reset: Owner -> 200 { ok: true }', r.status === 200 && r.body.ok === true && Object.keys(r.body).join() === 'ok');
  check('reset: response never contains the password or hash', !JSON.stringify(r.body).includes(TEMP) && !JSON.stringify(r.body).includes(t.password));
  check('reset: stored as a hash, must_change is true', t.must_change === true && t.password !== TEMP && auth.checkPassword(TEMP, t.password));
  check('reset: every session of that admin ended; old token 401', !db.sessions.some(s => s.admin_id === t.id) && (await me(req('GET', undefined, tok))).status === 401);
  check('reset: open admin reset links for that account are removed (customer links untouched)', !db.resets.some(x => x.hash === 'h1') && db.resets.some(x => x.hash === 'h2'));
  const au = db.audit.slice(k);
  check('reset: one audit row admin.password_reset, actor + target, empty details', au.length === 1 && au[0].action === 'admin.password_reset' && au[0].actor_id === O.id && au[0].target_id === t.id && JSON.stringify(au[0].detail) === '{}');
  check('reset: the password is not in the audit log or any log line', !JSON.stringify(db.audit).includes(TEMP) && !logs.some(l => l.includes(TEMP) || l.includes(t.password)));
  check('reset: nothing implies an email is sent', !JSON.stringify(db.audit).match(/e-?mail sent|invite/i));
  check('reset: shared lock taken before anything else', hooks.queries.indexOf('SELECT pg_advisory_xact_lock($1)') >= 0 && hooks.queries.indexOf('SELECT pg_advisory_xact_lock($1)') < hooks.queries.findIndex(x => /FOR SHARE$/.test(x)));
  r = await login(req('POST', { email: t.email, password: PW }));
  check('reset: the old password no longer works', r.status === 401);
  r = await login(req('POST', { email: t.email, password: TEMP }));
  check('reset: the temporary password works and reports mustChange', r.status === 200 && r.body.admin.mustChange === true && r.body.admin.role === 'order_manager');
  const ntok = r.body.token;
  check('reset: /me works, data routes stay blocked (403) until they choose a password', (await me(req('GET', undefined, ntok))).status === 200 && (await stats(req('GET', undefined, ntok))).status === 403);
  r = await changePw(req('POST', { current: TEMP, password: 'TheirOwnPassword#9' }, ntok));
  check('reset: they can then choose their own password', r.status === 200 && t.must_change === false);
}
{
  const t = addAdmin('product_manager'); const s0 = snapshot();
  const bad = [
    ['missing password', {}], ['password not text', { password: 12345678 }], ['too short', { password: 'short1' }],
    ['too long', { password: 'x'.repeat(201) }], ['the default password', { password: 'Rarevo@2026' }],
    ['same as the admin\'s email (any case)', { password: t.email.toUpperCase() }]
  ];
  for (const [label, body] of bad) {
    const s = snapshot(); const r = await reset(t.id, body, Ot);
    check(`reset: ${label} -> 400, nothing saved`, r.status === 400 && snapshot() === s, JSON.stringify(r));
    check(`reset: ${label} -> error does not repeat the password`, !(body.password && String(body.password).length > 5 && JSON.stringify(r.body).includes(String(body.password))));
  }
  let r = await reset(t.id, undefined, Ot, '{nope'); check('reset: invalid JSON -> 400', r.status === 400);
  r = await reset(t.id, undefined, Ot, 'null'); check('reset: JSON null -> 400', r.status === 400);
  r = await reset(t.id, undefined, Ot, '[1]'); check('reset: JSON list -> 400', r.status === 400);
  check('reset: no bad request changed anything', snapshot() === s0);
  r = await reset('bad id!', { password: TEMP }, Ot); check('reset: invalid id -> 400', r.status === 400);
  const s = snapshot(); r = await reset('a99999', { password: TEMP }, Ot); check('reset: unknown id -> 404', r.status === 404 && snapshot() === s);
  r = await reset(O.id, { password: TEMP }, Ot);
  check('reset: your own account -> 409 (use Change password), nothing saved', r.status === 409 && /Change password/.test(r.body.error) && auth.checkPassword(PW, O.password));
}
{
  const t = addAdmin('admin');
  for (const role of ['admin', 'order_manager', 'product_manager']) {
    const tok = sessionFor(addAdmin(role)); const s = snapshot(); const r = await reset(t.id, { password: TEMP }, tok);
    check(`reset: ${role} -> 403 and nothing saved`, r.status === 403 && snapshot() === s);
  }
  let r = await reset(t.id, { password: TEMP }); check('reset: not signed in -> 401', r.status === 401);
  const mc = addAdmin('owner', { must_change: true }); r = await reset(t.id, { password: TEMP }, sessionFor(mc)); check('reset: an Owner who must still change their password -> 403', r.status === 403 && auth.checkPassword(PW, t.password));
  const dis = addAdmin('owner'), dt = sessionFor(dis); dis.active = false; r = await reset(t.id, { password: TEMP }, dt); check('reset: a disabled Owner -> 401', r.status === 401 && auth.checkPassword(PW, t.password));
  const o4 = addAdmin('owner'), t4 = sessionFor(o4);
  hooks.onActorCheck = () => { o4.role = 'admin'; hooks.onActorCheck = null; };
  r = await reset(t.id, { password: TEMP }, t4);
  check('reset: actor demoted at the last moment -> 403, password unchanged', r.status === 403 && auth.checkPassword(PW, t.password) && !db.audit.some(a => a.actor_id === o4.id));
  // all-or-nothing
  const s = snapshot(); hooks.failAuditInsert = true; r = await reset(t.id, { password: TEMP }, Ot); hooks.failAuditInsert = false;
  check('reset: if the audit row cannot be written, the password is NOT changed and sessions stay', r.status === 500 && snapshot() === s && auth.checkPassword(PW, t.password));
  // a disabled admin can have a password reset, but stays disabled
  const d = addAdmin('admin', { active: false }); r = await reset(d.id, { password: TEMP }, Ot);
  check('reset: works on a disabled admin, who stays disabled', r.status === 200 && d.active === false && (await login(req('POST', { email: d.email, password: TEMP }))).status === 401);
}
{
  const o5 = addAdmin('owner'), t5 = sessionFor(o5); const t = addAdmin('admin'); let last;
  for (let i = 0; i < 10; i++) last = await reset(t.id, { password: TEMP + i }, t5);
  check('reset: 10 resets in a row are allowed', last.status === 200);
  last = await reset(t.id, { password: TEMP + 'z' }, t5);
  check('reset: the 11th is throttled (429) and changes nothing', last.status === 429 && auth.checkPassword(TEMP + '9', t.password));
}

done();
loud(failed ? `\n${failed} of ${n} check(s) FAILED` : `\nAll ${n} checks passed.`);
process.exitCode = failed ? 1 : 0;
