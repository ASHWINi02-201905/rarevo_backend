/* Offline test of Owner-only admin management (Stage 3a: list + create), the first-admin script, and (Stage 3c-2)
   the reset-admin / set-admin-email / check-admin scripts, which may only ever act on the oldest ACTIVE Owner.
   Runs the REAL route files and create-admin.js against an in-memory fake database. No network, no Neon.
   Usage: node scripts/test-admin-management.js */
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.JWT_SECRET = 'offline-test-secret';
process.env.DATA_DIR = path.join(os.tmpdir(), 'rarevo-offline-test');
process.env.DATABASE_URL = 'postgresql://offline-test@localhost/never-used'; // pg is replaced by a stand-in, so nothing connects
process.env.ADMIN_EMAIL = 'First.Owner@Test.Local';
process.env.ADMIN_PASSWORD = 'FirstOwner#2026';
delete process.env.SMTP_HOST;
register('./test-support/loader.mjs', import.meta.url);

const { createFakeDb } = await import('./test-support/fake-db.mjs');
const fake = createFakeDb(); const { db, hooks } = fake;
globalThis.__fakeDb = fake.api;

const auth = await import('../lib/auth.js');
const { PERMISSIONS, ROLES, ROLE_LABELS } = await import('../lib/permissions.js');
const R = async p => (await import('../app/api/admin/' + p + '/route.js'));
const adminsRoute = await R('admins');
const login = (await R('login')).POST, me = (await R('me')).GET, password = (await R('password')).POST, stats = (await R('stats')).GET;

let failed = 0, n = 0;
const check = (name, ok, extra) => { n++; (console._log || console.log)((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + (extra || ''))); if (!ok) failed++; };
let ipN = 0;
const req = (method, body, token, raw) => new Request('http://offline.test/x', {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.1.0.' + (++ipN), ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body)
});
const call = (h, r) => h(r);
const PW = 'GoodPassword#1';
let idN = 0;
function addAdmin(role, o = {}) {
  const a = { id: 'a' + (++idN), name: role + ' person', email: `${role}${idN}@test.local`, password: auth.hashPassword(PW), must_change: false, role, active: true, created_at: 1000 + idN, ...o };
  db.admins.push(a); return a;
}
function sessionFor(a) {
  const s = { id: crypto.randomBytes(8).toString('hex'), admin_id: a.id, created_at: Date.now(), exp: Date.now() + 3600e3 };
  db.sessions.push(s); return auth.makeToken({ sub: a.id, role: 'admin', sid: s.id }, 3600);
}
// Capture everything the code prints, so we can prove no password reaches the logs.
const logs = [];
for (const k of ['log', 'info', 'warn', 'error']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); }; console['_' + k] = orig; }
const loud = (...a) => console._log(...a);
const done = () => (console.log = console._log, console.error = console._error, console.warn = console._warn, console.info = console._info);
const snapshot = () => JSON.stringify({ a: db.admins.map(x => ({ ...x })), au: db.audit });

/* ---------- create-admin.js: first-admin script ---------- */
let run = 0;
const runScript = async () => { const before = logs.length; process.exitCode = undefined; await import('./create-admin.js?run=' + (++run)); const out = logs.slice(before).join('\n'); const code = process.exitCode; process.exitCode = undefined; return { out, code }; };
{
  let r = await runScript();
  check('create-admin: empty database -> creates exactly one admin', db.admins.length === 1 && !r.code);
  check('create-admin: that admin is an Owner, email lowercased, no forced password change', db.admins[0].role === 'owner' && db.admins[0].email === 'first.owner@test.local' && db.admins[0].must_change === false && db.admins[0].active === true);
  check('create-admin: stored password is a hash that matches ADMIN_PASSWORD', auth.checkPassword('FirstOwner#2026', db.admins[0].password) && db.admins[0].password !== 'FirstOwner#2026');
  check('create-admin: the password is not printed', !r.out.includes('FirstOwner#2026'));
  const snap = snapshot();
  r = await runScript(); const r2 = await runScript();
  check('create-admin: running it again changes nothing', snapshot() === snap && db.admins.length === 1 && !r.code && !r2.code);
  check('create-admin: says nothing was created or changed', /already exists/.test(r.out));
}
{
  // an existing NON-owner admin that has the same email as ADMIN_EMAIL must not be promoted
  db.admins.length = 0;
  const pm = addAdmin('product_manager', { email: 'first.owner@test.local' }); const oldPw = pm.password;
  const r = await runScript();
  check('create-admin: existing admin with the same email is NOT promoted', pm.role === 'product_manager' && pm.password === oldPw && db.admins.length === 1 && !r.code);
  db.admins.length = 0; addAdmin('admin'); addAdmin('order_manager');
  await runScript();
  check('create-admin: when other admins exist (even with no Owner) it adds no Owner', db.admins.length === 2 && !db.admins.some(a => a.role === 'owner'));
  db.admins.length = 0; addAdmin('owner'); addAdmin('owner');
  await runScript();
  check('create-admin: when Owners exist it never adds another', db.admins.length === 2);
  db.admins.length = 0;
}

/* ---------- LIST ---------- */
db.admins.length = 0; db.audit.length = 0; db.sessions.length = 0;
const owner = addAdmin('owner'), ownerTok = sessionFor(owner);
const off = addAdmin('admin', { active: false, name: 'Disabled Dee' });
addAdmin('order_manager'); addAdmin('product_manager', { must_change: true });
{
  let r = await call(adminsRoute.GET, req('GET', undefined, ownerTok));
  check('list: Owner -> 200 with every admin, including disabled ones', r.status === 200 && r.body.admins.length === 4 && r.body.admins.some(a => a.id === off.id && a.active === false));
  check('list: each entry has id, name, email, role, roleLabel, active, mustChange, createdAt', r.body.admins.every(a => ['id', 'name', 'email', 'role', 'roleLabel', 'active', 'mustChange', 'createdAt'].every(k => k in a) && a.roleLabel === ROLE_LABELS[a.role]));
  check('list: sorted oldest first', r.body.admins.every((a, i, x) => !i || x[i - 1].createdAt <= a.createdAt));
  check('list: no password or hash anywhere in the response', !/password/i.test(JSON.stringify(r.body)) && !JSON.stringify(r.body).includes(':'.repeat(0) + db.admins[0].password));
  check('list: mustChange flag is reported', r.body.admins.some(a => a.mustChange === true));
  for (const role of ['admin', 'order_manager', 'product_manager']) {
    r = await call(adminsRoute.GET, req('GET', undefined, sessionFor(addAdmin(role))));
    check(`list: ${role} -> 403`, r.status === 403 && r.body.error === 'You do not have permission to do that.');
  }
  r = await call(adminsRoute.GET, req('GET'));
  check('list: not signed in -> 401', r.status === 401);
  const dis = addAdmin('owner'), dt = sessionFor(dis); dis.active = false;
  r = await call(adminsRoute.GET, req('GET', undefined, dt));
  check('list: a disabled Owner is refused (401)', r.status === 401);
  const mc = addAdmin('owner', { must_change: true });
  r = await call(adminsRoute.GET, req('GET', undefined, sessionFor(mc)));
  check('list: an Owner who still must change their password -> 403 (enforced on the server)', r.status === 403 && /change/i.test(r.body.error));
}

/* ---------- CREATE ---------- */
const TEMP = 'Temp#Pass2026!x';
const post = (body, tok = ownerTok, raw) => call(adminsRoute.POST, req('POST', body, tok, raw));
{
  logs.length = 0;
  for (const role of ROLES) {
    const before = db.admins.length, auditBefore = db.audit.length;
    const email = `New.${role}@Test.Local`;
    const r = await post({ name: '  New ' + role + '  ', email, role, password: TEMP + role });
    const row = db.admins.find(a => a.email === email.toLowerCase());
    check(`create ${role}: 200 and a new account exists`, r.status === 200 && db.admins.length === before + 1 && !!row);
    check(`create ${role}: response has the new admin with role, active, mustChange=true`, r.body.admin && r.body.admin.role === role && r.body.admin.roleLabel === ROLE_LABELS[role] && r.body.admin.active === true && r.body.admin.mustChange === true && r.body.admin.email === email.toLowerCase() && r.body.admin.name === 'New ' + role);
    check(`create ${role}: stored must_change is true and the password is stored only as a hash`, row.must_change === true && row.password !== TEMP + role && auth.checkPassword(TEMP + role, row.password));
    check(`create ${role}: response never contains the password or hash`, !JSON.stringify(r.body).includes(TEMP) && !JSON.stringify(r.body).includes(row.password));
    const au = db.audit[db.audit.length - 1];
    check(`create ${role}: one audit row (admin.create) with actor and target`, db.audit.length === auditBefore + 1 && au.action === 'admin.create' && au.actor_id === owner.id && au.actor_email === owner.email && au.target_id === row.id && au.target_email === row.email && au.detail.role === role);
  }
  check('create: Owners can create other Owners', db.admins.some(a => a.email === 'new.owner@test.local' && a.role === 'owner'));
  check('create: no password in the audit log', !JSON.stringify(db.audit).includes(TEMP) && !db.audit.some(a => /pass/i.test(JSON.stringify(a.detail))));
  check('create: no password or hash was printed to any log', !logs.some(l => l.includes(TEMP) || db.admins.some(a => l.includes(a.password))));
  check('create: nothing implies an email is sent', !JSON.stringify(db.audit).match(/e-?mail sent|invite/i));
}
{
  const before = snapshot();
  let r = await post({ name: 'Dup', email: 'NEW.ADMIN@test.local', role: 'admin', password: TEMP });
  check('create: duplicate email (any letter case) -> 409', r.status === 409 && /already exists/.test(r.body.error));
  check('create: duplicate leaves no new account and no audit row', snapshot() === before);

  const bad = [
    ['missing name', { email: 'a1@test.local', role: 'admin', password: TEMP }],
    ['blank name', { name: '   ', email: 'a2@test.local', role: 'admin', password: TEMP }],
    ['name not text', { name: { x: 1 }, email: 'a3@test.local', role: 'admin', password: TEMP }],
    ['bad email', { name: 'X', email: 'not-an-email', role: 'admin', password: TEMP }],
    ['missing role', { name: 'X', email: 'a4@test.local', password: TEMP }],
    ['unknown role', { name: 'X', email: 'a5@test.local', role: 'superadmin', password: TEMP }],
    ['role wrong case', { name: 'X', email: 'a6@test.local', role: 'Owner', password: TEMP }],
    ['password too short', { name: 'X', email: 'a7@test.local', role: 'admin', password: 'short1' }],
    ['password too long', { name: 'X', email: 'a8@test.local', role: 'admin', password: 'x'.repeat(201) }],
    ['default password', { name: 'X', email: 'a9@test.local', role: 'admin', password: 'Rarevo@2026' }],
    ['password same as email', { name: 'X', email: 'same.pass@test.local', role: 'admin', password: 'Same.Pass@Test.Local' }],
    ['password not text', { name: 'X', email: 'a10@test.local', role: 'admin', password: 12345678 }],
    ['empty body', {}]
  ];
  for (const [label, body] of bad) {
    const b4 = snapshot(); r = await post(body);
    check(`create: ${label} -> 400, nothing saved`, r.status === 400 && snapshot() === b4, JSON.stringify(r));
    check(`create: ${label} -> the error message does not repeat the password`, !JSON.stringify(r.body).includes(TEMP) && !(body.password && String(body.password).length > 5 && JSON.stringify(r.body).includes(String(body.password))));
  }
  let b4 = snapshot(); r = await post(undefined, ownerTok, '{not json');
  check('create: invalid JSON -> 400', r.status === 400 && snapshot() === b4);
  b4 = snapshot(); r = await post(undefined, ownerTok, 'null');
  check('create: JSON null -> 400', r.status === 400 && snapshot() === b4);
  r = await post(undefined, ownerTok, '[1,2]');
  check('create: JSON list -> 400', r.status === 400);
}
{
  const ok = { name: 'X', email: 'blocked@test.local', role: 'admin', password: TEMP };
  for (const role of ['admin', 'order_manager', 'product_manager']) {
    const tok = sessionFor(addAdmin(role)); const b4 = snapshot(); const r = await post(ok, tok);
    check(`create: ${role} -> 403 and nothing saved`, r.status === 403 && snapshot() === b4);
  }
  let r = await call(adminsRoute.POST, req('POST', ok));
  check('create: not signed in -> 401', r.status === 401);
  const mc = addAdmin('owner', { must_change: true });
  r = await post(ok, sessionFor(mc));
  check('create: an Owner who still must change their password -> 403', r.status === 403 && !db.admins.some(a => a.email === 'blocked@test.local'));
  const dis = addAdmin('owner'), dt = sessionFor(dis); dis.active = false;
  r = await post(ok, dt);
  check('create: a disabled Owner -> 401', r.status === 401 && !db.admins.some(a => a.email === 'blocked@test.local'));
}
{
  // actor is demoted after passing the first permission check but before the transaction -> refused, nothing saved
  const o2 = addAdmin('owner'), t2 = sessionFor(o2); const b4 = snapshot();
  hooks.onActorCheck = () => { o2.role = 'admin'; hooks.onActorCheck = null; };
  const r = await post({ name: 'Race', email: 'race@test.local', role: 'admin', password: TEMP }, t2);
  check('create: actor demoted at the last moment -> 403, no account, no audit row', r.status === 403 && !db.admins.some(a => a.email === 'race@test.local') && db.audit.length === JSON.parse(b4).au.length);
  // audit write fails -> the new account is rolled back too (all or nothing)
  hooks.failAuditInsert = true; const count = db.admins.length;
  const r2 = await post({ name: 'Half', email: 'half@test.local', role: 'admin', password: TEMP });
  hooks.failAuditInsert = false;
  check('create: if the audit row cannot be written, the account is NOT created either', r2.status === 500 && db.admins.length === count && !db.admins.some(a => a.email === 'half@test.local'));
}
{
  // throttle: 10 attempts per 10 minutes per Owner
  const o3 = addAdmin('owner'), t3 = sessionFor(o3); let last;
  for (let i = 0; i < 10; i++) last = await post({ name: 'T' + i, email: `t${i}@test.local`, role: 'admin', password: TEMP }, t3);
  check('create: 10 quick creates are allowed', last.status === 200);
  last = await post({ name: 'T11', email: 't11@test.local', role: 'admin', password: TEMP }, t3);
  check('create: the 11th in a row is throttled (429)', last.status === 429 && !db.admins.some(a => a.email === 't11@test.local'));
}

/* ---------- the new admin\'s first sign-in (mustChange enforced by the server) ---------- */
{
  for (const role of ['order_manager', 'product_manager', 'admin']) {
    const email = `first.${role}@test.local`;
    const created = await post({ name: 'First ' + role, email, role, password: TEMP + '1' }, sessionFor(addAdmin('owner')));
    let r = await call(login, req('POST', { email, password: TEMP + '1' }));
    check(`first sign-in (${role}): temporary password works and reports mustChange`, r.status === 200 && r.body.admin.mustChange === true && r.body.admin.role === role);
    const tok = r.body.token;
    r = await call(me, req('GET', undefined, tok));
    check(`first sign-in (${role}): /me works so the panel can show the change-password screen`, r.status === 200 && r.body.admin.mustChange === true);
    r = await call(stats, req('GET', undefined, tok));
    check(`first sign-in (${role}): data routes are blocked (403) until the password is changed`, r.status === 403 && /change/i.test(r.body.error));
    r = await call(adminsRoute.GET, req('GET', undefined, tok));
    check(`first sign-in (${role}): admin management is blocked too`, r.status === 403);
    r = await call(password, req('POST', { current: TEMP + '1', password: TEMP + '1' }, tok));
    check(`first sign-in (${role}): cannot "change" to the same temporary password`, r.status === 400);
    r = await call(password, req('POST', { current: TEMP + '1', password: 'MyOwnPassword#77' }, tok));
    check(`first sign-in (${role}): choosing their own password works`, r.status === 200 && db.admins.find(a => a.email === email).must_change === false);
    r = await call(stats, req('GET', undefined, tok));
    check(`after the change (${role}): stats is ${PERMISSIONS[role].includes('stats.read') ? 'allowed' : 'still refused (role has no stats access)'}`, PERMISSIONS[role].includes('stats.read') ? r.status === 200 : (r.status === 403 && r.body.error === 'You do not have permission to do that.'));
    r = await call(adminsRoute.GET, req('GET', undefined, tok));
    check(`after the change (${role}): still cannot manage admins`, r.status === 403 && r.body.error === 'You do not have permission to do that.');
    r = await call(login, req('POST', { email, password: TEMP + '1' }));
    check(`after the change (${role}): the temporary password no longer works`, r.status === 401);
  }
}


/* ---------- Stage 3c-2: reset-admin.js, set-admin-email.js, check-admin.js ---------- */
{
  const origArgv = process.argv;
  let scriptRun = 0;
  const runCli = async (script, ...args) => {
    process.argv = [origArgv[0], 'scripts/' + script + '.js', ...args];
    process.exitCode = undefined; const before = logs.length;
    await import('./' + script + '.js?cli=' + (++scriptRun));
    const out = logs.slice(before).join('\n'), code = process.exitCode; process.exitCode = undefined; process.argv = origArgv;
    return { out, code };
  };
  const reset = (...a) => runCli('reset-admin', ...a), setEmail = (...a) => runCli('set-admin-email', ...a), checkAdmin = (...a) => runCli('check-admin', ...a);
  const roles = () => JSON.stringify(db.admins.map(a => [a.id, a.role, a.active]));
  const wipe = () => { db.admins.length = 0; db.sessions.length = 0; db.audit.length = 0; db.resets.length = 0; };
  const NEWPW = 'BrandNew#Pass77';
  const sessFor = a => { sessionFor(a); sessionFor(a); };

  // --- a non-Owner is the OLDEST account; the oldest ACTIVE Owner is a later one ---
  wipe();
  const pm0 = addAdmin('product_manager', { created_at: 1 }), om0 = addAdmin('order_manager', { created_at: 2 }), ownerOld = addAdmin('owner', { created_at: 3 }), ownerNew = addAdmin('owner', { created_at: 4 }), adm0 = addAdmin('admin', { created_at: 5 });
  for (const a of db.admins) sessFor(a);
  {
    const rolesBefore = roles(), others = db.admins.filter(a => a.id !== ownerOld.id).map(a => ({ ...a })), oldEmail = ownerOld.email;
    let r = await setEmail('  New.Owner@Test.Local ');
    check('set-admin-email: oldest account is a Product Manager -> the oldest active OWNER is changed instead', !r.code && ownerOld.email === 'new.owner@test.local' && /Owner email changed/.test(r.out) && r.out.includes(oldEmail));
    check('set-admin-email: email is trimmed and lowercased', ownerOld.email === 'new.owner@test.local');
    check('set-admin-email: the oldest (non-Owner) account and every other admin are untouched', db.admins.filter(a => a.id !== ownerOld.id).every(a => JSON.stringify(a) === JSON.stringify(others.find(o => o.id === a.id))));
    check('set-admin-email: no role or active status changed', roles() === rolesBefore);
    check('set-admin-email: sessions are not touched', db.sessions.filter(s => s.admin_id === ownerOld.id).length === 2 && db.sessions.length === 10);

    const hashBefore = ownerOld.password; const sess = db.sessions.length;
    r = await reset('Reset.Owner@Test.Local', NEWPW);
    check('reset-admin: resets the oldest active OWNER, not the oldest account', !r.code && ownerOld.email === 'reset.owner@test.local' && auth.checkPassword(NEWPW, ownerOld.password) && ownerOld.password !== hashBefore && ownerOld.must_change === false);
    check('reset-admin: the Product Manager, Order Manager, second Owner and Admin keep their email and password', [pm0, om0, ownerNew, adm0].every(a => auth.checkPassword(PW, a.password) && !a.email.startsWith('reset.')));
    check('reset-admin: no role or active status changed', roles() === rolesBefore);
    check('reset-admin: only the reset Owner is signed out; other admins keep their sessions', !db.sessions.some(s => s.admin_id === ownerOld.id) && db.sessions.length === sess - 2 && db.sessions.filter(s => s.admin_id === ownerNew.id).length === 2);
    check('reset-admin: the new password is never printed', !r.out.includes(NEWPW) && !logs.some(l => l.includes(NEWPW)));
    const again = await reset('reset.owner@test.local', NEWPW);
    check('reset-admin: running it again with the same email is fine and changes no role', !again.code && roles() === rolesBefore);

    // check-admin shows the role and only reads
    const snap = snapshot();
    r = await checkAdmin();
    check('check-admin: shows the role of the target and of every account', !r.code && /Role\s*: owner/.test(r.out) && /- product_manager: product_manager\d+@test\.local/.test(r.out) && /- order_manager: /.test(r.out) && /- admin: /.test(r.out) && /Admin accounts\s*: 5/.test(r.out));
    check('check-admin: names the OLDEST ACTIVE OWNER as the target', /Oldest active Owner: reset\.owner@test\.local/.test(r.out));
    r = await checkAdmin('reset.owner@test.local', NEWPW);
    check('check-admin: email + right password -> MATCHES and CORRECT', /MATCHES the oldest active Owner/.test(r.out) && /Password check\s*: CORRECT/.test(r.out));
    r = await checkAdmin('reset.owner@test.local', 'WrongPassword#1');
    check('check-admin: wrong password -> WRONG', /Password check\s*: WRONG/.test(r.out));
    r = await checkAdmin(pm0.email.toUpperCase(), PW);
    check('check-admin: an email that belongs to a Product Manager says so, and the password is NOT checked against anyone', /belongs to a product_manager account, not the oldest active Owner/.test(r.out) && /skipped/.test(r.out) && !/CORRECT|WRONG/.test(r.out));
    r = await checkAdmin('nobody@test.local');
    check('check-admin: an unknown email -> DOES NOT MATCH', /DOES NOT MATCH any admin account/.test(r.out));
    r = await checkAdmin('reset.owner@test.local', NEWPW);
    check('check-admin: never prints the password typed or any stored hash', !r.out.includes(NEWPW) && !db.admins.some(a => r.out.includes(a.password)) && !logs.some(l => db.admins.some(a => l.includes(a.password))));
    check('check-admin: read-only (nothing changed after five runs)', snapshot() === snap);
  }

  // --- the oldest Owner is DISABLED -> the oldest ACTIVE Owner is used ---
  {
    wipe();
    const dis = addAdmin('owner', { created_at: 1, active: false }), a1 = addAdmin('admin', { created_at: 2 }), own = addAdmin('owner', { created_at: 3 });
    const rolesBefore = roles(); const disBefore = JSON.stringify(dis);
    const r = await setEmail('active.owner@test.local');
    check('disabled Owner: a disabled Owner is skipped; the oldest ACTIVE Owner is changed', !r.code && own.email === 'active.owner@test.local' && JSON.stringify(dis) === disBefore && a1.email.startsWith('admin'));
    check('disabled Owner: roles and active statuses unchanged (the disabled Owner stays disabled)', roles() === rolesBefore && dis.active === false);
    const c = await checkAdmin();
    check('check-admin: lists the disabled Owner as disabled, targets the active one', /- owner \(disabled\): /.test(c.out) && /Oldest active Owner: active\.owner@test\.local/.test(c.out));
  }

  // --- NO active Owner: stop, exit non-zero, change nothing, never fall back ---
  {
    wipe();
    addAdmin('admin', { created_at: 1 }); addAdmin('order_manager', { created_at: 2 }); addAdmin('product_manager', { created_at: 3 }); addAdmin('owner', { created_at: 4, active: false });
    for (const a of db.admins) sessFor(a);
    const snap = snapshot(), rolesBefore = roles();
    let r = await reset('rescue@test.local', NEWPW);
    check('no active Owner: reset-admin stops with a clear message and a non-zero exit', r.code === 1 && /No active Owner account found/.test(r.out) && /4 admin account\(s\)/.test(r.out) && /never falls back to another role/.test(r.out) && /database owner/.test(r.out));
    check('no active Owner: reset-admin changed nothing (no fallback to Admin / Order Manager / Product Manager / disabled Owner)', snapshot() === snap && roles() === rolesBefore);
    r = await setEmail('rescue@test.local');
    check('no active Owner: set-admin-email stops with a clear message and a non-zero exit', r.code === 1 && /No active Owner account found/.test(r.out) && /never falls back/.test(r.out));
    check('no active Owner: set-admin-email changed nothing', snapshot() === snap && roles() === rolesBefore);
    check('no active Owner: the message gives no SQL and no recovery command', !/\b(UPDATE|SELECT|INSERT)\b/.test(r.out) && !/set-role/.test(r.out));
    r = await checkAdmin('rescue@test.local', NEWPW);
    check('check-admin: no active Owner -> says so, exits non-zero, still shows every role', r.code === 1 && /Active Owner\s*: \(none\)/.test(r.out) && /- admin: /.test(r.out) && /- owner \(disabled\): /.test(r.out) && /- product_manager: /.test(r.out));
    check('check-admin: with no Owner there is no password check at all', !/CORRECT|WRONG/.test(r.out));
    check('check-admin: changed nothing', snapshot() === snap);
  }

  // --- no admins at all: nothing is created ---
  {
    wipe();
    let r = await reset('first@test.local', NEWPW), r2 = await setEmail('first@test.local'), r3 = await checkAdmin();
    check('no admins at all: reset-admin and set-admin-email exit non-zero and create nothing', r.code === 1 && r2.code === 1 && db.admins.length === 0 && /No admin accounts exist/.test(r.out + r2.out));
    check('no admins at all: check-admin reports it and exits non-zero', r3.code === 1 && /Admin accounts\s*: 0/.test(r3.out));
  }

  // --- the Owner is the only admin ---
  {
    wipe(); const only = addAdmin('owner'); sessFor(only);
    let r = await setEmail(only.email.toUpperCase());
    check('set-admin-email: the same email -> says nothing changed, exit 0', !r.code && /already/.test(r.out) && /Nothing was changed/.test(r.out));
    r = await reset('solo@test.local', NEWPW);
    check('reset-admin: a lone Owner can be reset', !r.code && only.email === 'solo@test.local' && auth.checkPassword(NEWPW, only.password) && only.role === 'owner' && only.active === true);
  }

  // --- bad input: usage, non-zero, nothing changed ---
  {
    wipe(); const o = addAdmin('owner'); sessFor(o); addAdmin('admin');
    const snap = snapshot(); hooks.queries.length = 0;
    const cases = [
      ['reset-admin', [], 'no arguments'], ['reset-admin', ['not-an-email', NEWPW], 'bad email'], ['reset-admin', ['x@test.local', 'short1'], 'short password'],
      ['reset-admin', ['x@test.local', 'Rarevo@2026'], 'the default password'], ['reset-admin', ['x@test.local'], 'missing password'],
      ['set-admin-email', [], 'no arguments'], ['set-admin-email', ['nope'], 'bad email']
    ];
    for (const [sc, args, label] of cases) {
      const r = await runCli(sc, ...args);
      check(`${sc}: ${label} -> usage message, non-zero exit, nothing changed`, r.code === 1 && /Usage:/.test(r.out) && snapshot() === snap && !r.out.includes('Rarevo@2026') && !r.out.includes('short1'));
    }
    check('bad input: nothing reached the database', !hooks.queries.some(q => /FROM admins|UPDATE|DELETE|INSERT/.test(q)));
  }

  // --- the new email is already used by someone else ---
  {
    wipe(); const o = addAdmin('owner', { created_at: 1 }), other = addAdmin('product_manager', { created_at: 2, email: 'Taken.Person@Test.Local' }); sessFor(o);
    const snap = snapshot(), rolesBefore = roles();
    let r = await setEmail('taken.person@test.local');
    check('set-admin-email: an email used by another admin (any letter case) is refused, nothing changed', r.code === 1 && /already belongs to another admin/.test(r.out) && snapshot() === snap);
    r = await reset('TAKEN.person@test.local', NEWPW);
    check('reset-admin: an email used by another admin is refused; password and sessions untouched', r.code === 1 && /already belongs to another admin/.test(r.out) && snapshot() === snap && roles() === rolesBefore);
    void other;
  }

  // --- the Owner stops being an active Owner between the lookup and the update ---
  {
    wipe(); const o = addAdmin('owner', { created_at: 1 }); const keep = addAdmin('admin', { created_at: 2 }); sessFor(o);
    hooks.afterOwnerLookup = () => { o.active = false; hooks.afterOwnerLookup = null; };
    const snapAfterHook = () => snapshot();
    let r = await reset('late@test.local', NEWPW);
    const s1 = snapAfterHook();
    check('race: reset-admin refuses if the Owner was disabled at the last moment; email, password and sessions unchanged', r.code === 1 && /changed while this script was running/.test(r.out) && o.email !== 'late@test.local' && auth.checkPassword(PW, o.password) && db.sessions.filter(s => s.admin_id === o.id).length === 2 && o.active === false && keep.role === 'admin');
    o.active = true;
    hooks.afterOwnerLookup = () => { o.role = 'admin'; hooks.afterOwnerLookup = null; };
    r = await setEmail('late@test.local');
    check('race: set-admin-email refuses if the Owner was demoted at the last moment; no fallback, nothing changed', r.code === 1 && /changed while this script was running/.test(r.out) && o.email !== 'late@test.local' && o.role === 'admin' && keep.email !== 'late@test.local');
    void s1;
  }

  // --- the source of the three scripts ---
  {
    const fs = await import('node:fs');
    const src = n => fs.readFileSync(new URL('./' + n + '.js', import.meta.url), 'utf8');
    const strip = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const n of ['reset-admin', 'set-admin-email', 'check-admin']) {
      const s = strip(src(n));
      check(`${n}: no process.exit (it sets the exit code and cleans up)`, !/process\.exit\(/.test(s));
      check(`${n}: never uses "oldest admin" - every lookup is the oldest ACTIVE OWNER (or the full read-only list)`, !/ORDER BY created_at LIMIT 1/.test(s));
      check(`${n}: never inserts or deletes admins`, !/INSERT INTO admins/i.test(s) && !/DELETE FROM admins/i.test(s));
    }
    for (const n of ['reset-admin', 'set-admin-email']) {
      const s = strip(src(n));
      const sets = [...s.matchAll(/UPDATE admins SET ([^`'"]*?) WHERE/g)].map(m => m[1]);
      check(`${n}: the UPDATE sets only email/password/must_change - never role or active`, sets.length === 1 && sets.every(x => !/\b(role|active)\b/.test(x)), sets.join(' | '));
      check(`${n}: the UPDATE is guarded to an active Owner`, /WHERE id = \$\d AND role = 'owner' AND active = TRUE/.test(s));
      check(`${n}: the lookup is the oldest active Owner`, /WHERE role = 'owner' AND active = TRUE ORDER BY created_at, id LIMIT 1/.test(s));
      check(`${n}: does not mention a recovery script`, !/set-role/i.test(s));
    }
    const ca = strip(src('check-admin'));
    check('check-admin: no write SQL at all', !/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/i.test(ca));
    check('check-admin: reads the role', /SELECT id, email, role, active FROM admins/.test(ca));
    check('check-admin: the stored password is only ever passed to checkPassword, never printed', (ca.match(/\.password\b/g) || []).length === 1 && /auth\.checkPassword\(pw, rows\[0\]\.password\)/.test(ca) && !/SELECT[^`'"]*password[^`'"]*FROM admins ORDER BY/.test(ca));
    check('reset-admin: the password is never passed to console', !/console\.[a-z]+\([^)]*\bpw\b/.test(strip(src('reset-admin'))));
  }
  process.argv = origArgv;
  wipe();
}

done();
loud(failed ? `\n${failed} of ${n} check(s) FAILED` : `\nAll ${n} checks passed.`);
process.exitCode = failed ? 1 : 0;
