/* Offline test of the Owner-only, read-only audit log (Stage 3c-1): GET /api/admin/audit.
   Runs the REAL route files against an in-memory fake database. No network, no Neon.
   Usage: node scripts/test-admin-audit.js */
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
const adm = await import('../lib/admins.js');
const { AUDIT_ACTIONS, redactDetail, containsSecretKey, writeAudit } = adm;
const auditMod = await import('../app/api/admin/audit/route.js');
const AUDIT = auditMod.GET;
const adminsRoute = await import('../app/api/admin/admins/route.js');
const patchRoute = (await import('../app/api/admin/admins/[id]/route.js')).PATCH;
const pwRoute = (await import('../app/api/admin/admins/[id]/password/route.js')).POST;

let failed = 0, n = 0;
const check = (name, ok, extra) => { n++; (console._log || console.log)((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   ' + (extra || ''))); if (!ok) failed++; };
let ipN = 0;
const mk = (url, method, body, token) => new Request('http://offline.test' + url, {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.3.0.' + (++ipN), ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const get = (qs, tok) => AUDIT(mk('/api/admin/audit' + (qs ? '?' + qs : ''), 'GET', undefined, tok));
const PW = 'GoodPassword#1', TEMP = 'Temp#Audit2026!x';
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

/* ---------- setup: a real history made by the real routes (all six actions) ---------- */
const owner = addAdmin('owner'), ot = sessionFor(owner);
const member = addAdmin('order_manager');
const created = await adminsRoute.POST(mk('/x', 'POST', { name: 'Asha', email: 'asha@test.local', role: 'order_manager', password: TEMP }, ot));
const X = created.body.admin;
const doPatch = (id, body) => patchRoute(mk('/x', 'PATCH', body, ot), { params: Promise.resolve({ id }) });
await doPatch(X.id, { role: 'product_manager' });
await doPatch(X.id, { active: false });
await doPatch(X.id, { active: true });
await doPatch(X.id, { name: 'Asha K' });
await pwRoute(mk('/x', 'POST', { password: TEMP + '2' }, ot), { params: Promise.resolve({ id: X.id }) });
const realCount = db.audit.length;
check('setup: the real routes wrote 6 audit rows', created.status === 200 && realCount === 6, realCount);

/* ---------- who may call it ---------- */
{
  hooks.queries.length = 0;
  for (const role of ['admin', 'order_manager', 'product_manager']) {
    const tok = sessionFor(addAdmin(role)); const r = await get('', tok);
    check(`audit: ${role} -> 403`, r.status === 403 && r.body.error === 'You do not have permission to do that.' && !JSON.stringify(r.body).includes('entries'));
  }
  let r = await get(''); check('audit: not signed in -> 401', r.status === 401);
  const mc = addAdmin('owner', { must_change: true }); r = await get('', sessionFor(mc));
  check('audit: an Owner who must still change their password -> 403', r.status === 403 && /change/i.test(r.body.error));
  const dis = addAdmin('owner'), dt = sessionFor(dis); dis.active = false; r = await get('', dt);
  check('audit: a disabled Owner -> 401', r.status === 401);
  const dem = addAdmin('owner'), demT = sessionFor(dem); dem.role = 'admin'; r = await get('', demT);
  check('audit: an Owner demoted after sign-in is refused straight away (role read from the database)', r.status === 403);
  check('audit: refused callers never reach the audit table', !hooks.queries.some(q => /FROM admin_audit/.test(q)));
  r = await get('', ot); check('audit: Owner -> 200', r.status === 200 && Array.isArray(r.body.entries));
}

/* ---------- shape, order, real entries ---------- */
{
  const r = await get('', ot), e = r.body.entries;
  check('audit: response has exactly entries + nextBefore', Object.keys(r.body).sort().join() === 'entries,nextBefore');
  check('audit: 6 real entries, nextBefore is null', e.length === 6 && r.body.nextBefore === null);
  check('audit: each entry has id, at, action, actor{id,email}, target{id,email}, detail', e.every(x => Object.keys(x).sort().join() === 'action,actor,at,detail,id,target' && typeof x.id === 'number' && typeof x.at === 'number' && x.actor.id && x.actor.email && x.target.id && x.target.email && typeof x.detail === 'object'));
  check('audit: newest first', e.every((x, i) => !i || e[i - 1].id > x.id));
  check('audit: all six actions appear, each exactly once', AUDIT_ACTIONS.every(a => e.filter(x => x.action === a).length === 1) && AUDIT_ACTIONS.length === 6);
  const by = a => e.find(x => x.action === a);
  check('audit: role_change keeps from/to', by('admin.role_change').detail.from === 'order_manager' && by('admin.role_change').detail.to === 'product_manager');
  check('audit: rename keeps from/to', by('admin.rename').detail.to === 'Asha K');
  check('audit: create keeps role and name', by('admin.create').detail.role === 'order_manager' && by('admin.create').detail.name === 'Asha');
  check('audit: actor and target are the right people', e.every(x => x.actor.id === owner.id && x.actor.email === owner.email && x.target.id === X.id && x.target.email === 'asha@test.local'));
  const all = JSON.stringify(r.body);
  check('audit: no password, temporary password or hash anywhere in the response', !all.includes(TEMP) && !db.admins.some(a => all.includes(a.password)) && !/"password"/i.test(all));
}

/* ---------- paging: default 50, max 200 ---------- */
{
  const base = 1000;
  for (let i = 0; i < 244; i++) db.audit.push({ id: base + i, actor_id: owner.id, actor_email: owner.email, action: AUDIT_ACTIONS[i % 6], target_id: i % 2 ? 'tA' : 'tB', target_email: 'bulk@test.local', detail: { i }, created_at: 5000 + i });
  const total = db.audit.length;           // 250
  let r = await get('', ot);
  check('paging: default page size is 50, with a cursor', r.body.entries.length === 50 && r.body.nextBefore === r.body.entries[49].id);
  r = await get('limit=200', ot);
  check('paging: limit=200 is allowed and returns 200', r.status === 200 && r.body.entries.length === 200 && r.body.nextBefore === r.body.entries[199].id);
  for (const bad of ['limit=201', 'limit=0', 'limit=-1', 'limit=abc', 'limit=1.5', 'limit=', 'limit=1e2', 'limit=%205', 'limit=0050x', 'limit=1&limit=2', 'limit=9999999']) {
    r = await get(bad, ot); check(`paging: ${bad} -> 400`, r.status === 400 && !('entries' in r.body));
  }
  r = await get('limit=007', ot); check('paging: limit=007 is read as 7', r.status === 200 && r.body.entries.length === 7);
  for (const L of [50, 7, 1, 200]) {
    const ids = []; let cur = null, pages = 0;
    do { r = await get(`limit=${L}` + (cur ? `&before=${cur}` : ''), ot); ids.push(...r.body.entries.map(x => x.id)); cur = r.body.nextBefore; pages++; } while (cur && pages < 400);
    const want = db.audit.map(x => x.id).sort((a, b) => b - a);
    check(`paging: walking limit=${L} visits every entry once, newest first, ends with null`, ids.length === total && ids.join() === want.join() && cur === null, `${ids.length}/${total}`);
  }
  r = await get('limit=200&before=1194', ot);
  check('paging: when the page exactly fits what is left (200), there is no next page', r.body.entries.length === 200 && r.body.nextBefore === null);
  r = await get('limit=199&before=1194', ot);
  check('paging: one fewer than what is left -> there IS a next page', r.body.entries.length === 199 && r.body.nextBefore === r.body.entries[198].id);
  r = await get(`limit=200&before=${base + 100}`, ot);
  check('paging: before=<id> returns only older entries', r.body.entries.every(x => x.id < base + 100) && r.body.entries[0].id === base + 99);
  for (const bad of ['before=0', 'before=-5', 'before=abc', 'before=1e3', 'before=', 'before=1.5', 'before=1234567890123456', 'before=99999999999999999999', 'before=1&before=2']) {
    r = await get(bad, ot); check(`paging: ${bad} -> 400`, r.status === 400);
  }
  r = await get('before=1', ot); check('paging: before=1 -> 200, empty, no next page', r.status === 200 && r.body.entries.length === 0 && r.body.nextBefore === null);
}

/* ---------- filters ---------- */
{
  for (const a of AUDIT_ACTIONS) {
    const r = await get('limit=200&action=' + a, ot);
    const want = db.audit.filter(x => x.action === a).length;
    check(`filter: action=${a} -> only those (${want})`, r.status === 200 && r.body.entries.length === want && r.body.entries.every(x => x.action === a));
  }
  for (const bad of ['action=admin.delete', 'action=Admin.Create', 'action=', "action=admin.create'%20OR%20'1'='1", 'action=admin.%25', 'action=admin.create&action=admin.enable', 'action=*']) {
    const r = await get(bad, ot); check(`filter: ${bad} -> 400`, r.status === 400);
  }
  let r = await get('limit=200&target=' + X.id, ot);
  check('filter: target=<id> -> only that admin\'s entries', r.status === 200 && r.body.entries.length === 6 && r.body.entries.every(x => x.target.id === X.id));
  r = await get('limit=200&target=tA', ot); check('filter: another target id works', r.status === 200 && r.body.entries.length === 122 && r.body.entries.every(x => x.target.id === 'tA'));
  r = await get('target=a99999', ot); check('filter: unknown target -> 200, empty', r.status === 200 && r.body.entries.length === 0 && r.body.nextBefore === null);
  for (const bad of ['target=a%20b', 'target=' + 'x'.repeat(101), 'target=..%2f..', "target=a'b", 'target=', 'target=a&target=b']) { r = await get(bad, ot); check(`filter: ${bad.slice(0, 30)} -> 400`, r.status === 400); }
  r = await get(`limit=200&action=admin.disable&target=tA`, ot);
  check('filter: action + target together', r.status === 200 && r.body.entries.every(x => x.action === 'admin.disable' && x.target.id === 'tA'));
  r = await get(`limit=5&action=admin.create&before=${1000 + 200}`, ot);
  check('filter: action + paging together', r.status === 200 && r.body.entries.length === 5 && r.body.entries.every(x => x.action === 'admin.create' && x.id < 1200));
  r = await get('colour=blue&_=123', ot); check('filter: unknown parameters are ignored', r.status === 200);
}

/* ---------- read-only, and SQL safety ---------- */
{
  const s = snapshot(); hooks.queries.length = 0;
  for (const qs of ['', 'limit=3', 'action=admin.disable', 'target=' + X.id, 'before=1050&limit=10']) await get(qs, ot);
  check('read-only: GETs change nothing (admins, sessions, resets, audit)', snapshot() === s);
  const auditQs = hooks.queries.filter(q => /admin_audit/.test(q));
  check('read-only: every audit query is a SELECT and nothing else touches admin_audit', auditQs.length === 5 && auditQs.every(q => /^SELECT /.test(q)) && !hooks.queries.some(q => /^(INSERT|UPDATE|DELETE)/.test(q) && /admin_audit/.test(q)));
  check('read-only: the same fixed statement every time; no request text in the SQL', new Set(auditQs).size === 1 && !auditQs.some(q => q.includes(X.id) || q.includes('admin.disable')));
  check('read-only: the route exports only GET', Object.keys(auditMod).sort().join() === 'GET,dynamic');
}

/* ---------- redaction, at every depth ---------- */
{
  const token = auth.makeToken({ sub: 'x', role: 'admin', sid: 'abc' }, 60);
  const hash = auth.hashPassword('Hidden#Pass1');
  const secrets = ['S3cretPW!', 'tok-123', 'nested-hash', 'deep-api-key', 'cookie-value', 'bearer-xyz', 'sess-777', 'sig-999', 'cred-1', 'pk-1'];
  const bad = [
    { id: 9001, detail: { password: secrets[0], ok: 'visible', nested: { token: secrets[1], deeper: [{ hash: secrets[2], list: [{ apiKey: secrets[3] }] }] } } },
    { id: 9002, detail: { PASSWORD: 'UPPER-1', new_password: 'snake-2', passWord: 'camel-3', Authorization: secrets[5], 'api-key': 'dash-4', client_secret: 'cs-5', resetToken: 'rt-6', sessionId: secrets[6], Cookie: secrets[4], signature: secrets[7], credentials: { user: secrets[8] }, private_key: secrets[9] } },
    { id: 9003, detail: { note: hash, other: token, hex: 'a'.repeat(64), arr: [hash, token, { x: [[{ pass: 'arr-pass' }]]}] } },
    { id: 9004, detail: JSON.parse('{"__proto__":{"password":"proto-pass"},"keep":"yes"}') },
    { id: 9005, detail: [{ password: 'toplist-pass' }, 'plain'] },
    { id: 9006, detail: hash },
    { id: 9007, detail: null },
    { id: 9008, detail: 42 },
    { id: 9009, detail: { a: { b: { c: { d: { e: { f: { g: { h: { i: { password: 'too-deep-pass', safe: 'too-deep-safe' } } } } } } } } } } },
    { id: 9010, detail: { from: 'order_manager', to: 'admin', name: 'Asha K', role: 'owner', shipping: 'Plot 5', pinned: true, count: 3 } }
  ].map(x => ({ actor_id: owner.id, actor_email: owner.email, action: 'admin.create', target_id: 'inj', target_email: 'inj@test.local', created_at: 9000, ...x }));
  db.audit.push(...bad);
  const r = await get('limit=200&target=inj', ot); const out = JSON.stringify(r.body); const e = id => r.body.entries.find(x => x.id === id).detail;
  check('redaction: injected rows are returned (200)', r.status === 200 && r.body.entries.length === 10);
  const leaks = [...secrets, 'UPPER-1', 'snake-2', 'camel-3', 'dash-4', 'cs-5', 'rt-6', 'arr-pass', 'proto-pass', 'toplist-pass', 'too-deep-pass', hash, token, 'a'.repeat(64), hash.split(':')[1]];
  check('redaction: no secret value appears anywhere in the response', leaks.every(v => !out.includes(v)), leaks.filter(v => out.includes(v)).join());
  check('redaction: nested keys are replaced, harmless siblings stay', e(9001).password === '[redacted]' && e(9001).ok === 'visible' && e(9001).nested.token === '[redacted]' && e(9001).nested.deeper[0].hash === '[redacted]' && e(9001).nested.deeper[0].list[0].apiKey === '[redacted]');
  check('redaction: every key spelling is caught (case, snake, dash, camel)', Object.values(e(9002)).every(v => v === '[redacted]'));
  check('redaction: secret-looking VALUES under harmless keys are caught (hash, token, long hex), also inside arrays', e(9003).note === '[redacted]' && e(9003).other === '[redacted]' && e(9003).hex === '[redacted]' && e(9003).arr[0] === '[redacted]' && e(9003).arr[1] === '[redacted]');
  check('redaction: __proto__ is dropped, cannot pollute, harmless keys stay', e(9004).keep === 'yes' && !Object.prototype.hasOwnProperty.call(e(9004), '__proto__') && !JSON.stringify(e(9004)).includes('proto-pass') && ({}).password === undefined && Object.getPrototypeOf(e(9004)) === Object.prototype);
  check('redaction: a detail that is a list, a bare hash, null or a number is handled', Array.isArray(e(9005)) && e(9005)[0].password === '[redacted]' && e(9005)[1] === 'plain' && e(9006) === '[redacted]' && e(9007) === null && e(9008) === 42);
  check('redaction: very deep nesting is cut off, never passed through', JSON.stringify(e(9009)).includes('[truncated]') && !JSON.stringify(e(9009)).includes('too-deep'));
  check('redaction: normal details are left alone (from/to/name/role, "shipping", "pinned")', JSON.stringify(e(9010)) === JSON.stringify({ from: 'order_manager', to: 'admin', name: 'Asha K', role: 'owner', shipping: 'Plot 5', pinned: true, count: 3 }));
  check('redaction: the stored rows themselves were not modified by reading', db.audit.find(x => x.id === 9001).detail.password === secrets[0]);
  check('redaction: helper works directly too', redactDetail({ a: [{ b: { secret: 1 } }] }).a[0].b.secret === '[redacted]');
}

/* ---------- the write guard recurses too ---------- */
{
  const client = { async query() { client.hit = (client.hit || 0) + 1; return { rows: [] }; } };
  const act = { id: 'a1', email: 'a@test.local' }, tgt = { id: 'a2', email: 'b@test.local' };
  const tries = [['flat password', { password: 'x' }], ['nested object', { a: { token: 'x' } }], ['inside a list', { a: [{ b: { hash: 'x' } }] }], ['mixed case', { A: { ApiKey: 'x' } }], ['too deep to inspect', JSON.parse('{"a":'.repeat(12) + '1' + '}'.repeat(12))]];
  for (const [label, d] of tries) {
    client.hit = 0; let err = null; try { await writeAudit(client, act, 'admin.create', tgt, d); } catch (e) { err = e; }
    check(`write guard: ${label} -> refused, nothing written`, !!err && /never contain passwords/.test(err.message) && client.hit === 0);
  }
  client.hit = 0; await writeAudit(client, act, 'admin.role_change', tgt, { from: 'a', to: 'b', nested: { name: 'Asha' } });
  check('write guard: normal details are written', client.hit === 1);
  check('write guard: containsSecretKey is false for plain values', !containsSecretKey({ from: 'a', list: [1, 'x', { y: 2 }] }) && !containsSecretKey(null) && !containsSecretKey('password'));
}

/* ---------- nothing was logged ---------- */
check('no log line mentions a password, hash, token or temporary password', !logs.some(l => /password|S3cretPW|tok-123|Temp#Audit/i.test(l) || db.admins.some(a => l.includes(a.password))), logs.slice(0, 3).join(' | '));

done();
loud(failed ? `\n${failed} of ${n} check(s) FAILED` : `\nAll ${n} checks passed.`);
process.exitCode = failed ? 1 : 0;
