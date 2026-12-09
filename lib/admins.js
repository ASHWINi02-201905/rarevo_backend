/* Shared helpers for Owner-only admin management. Passwords are never returned, logged or written to the audit log. */
import { HttpError } from './http.js';
import cfg from './config.js';
import { ROLES, ROLE_LABELS, isRole } from './permissions.js';

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;   // scrypt work grows with length; keep it bounded

export const ADMIN_COLS = `id, name, email, role, active, must_change AS "mustChange", created_at AS "createdAt"`;

// The shape sent to the browser. No password hash, ever.
export const adminListOut = r => ({
  id: r.id,
  name: r.name,
  email: r.email,
  role: r.role,
  roleLabel: ROLE_LABELS[r.role] || '',
  active: !!r.active,
  mustChange: !!r.mustChange,
  createdAt: Number(r.createdAt)
});

const text = (v, field, max) => {
  if (typeof v !== 'string') throw new HttpError(400, `Enter the ${field}.`);
  return v.trim().slice(0, max);
};

// Rules for a temporary password. The message never repeats the password.
export function checkTempPassword(pw, email) {
  if (typeof pw !== 'string') throw new HttpError(400, 'Enter a temporary password.');
  if (pw.length < MIN_PASSWORD) throw new HttpError(400, `The temporary password must be at least ${MIN_PASSWORD} characters.`);
  if (pw.length > MAX_PASSWORD) throw new HttpError(400, `The temporary password must be at most ${MAX_PASSWORD} characters.`);
  if (pw === cfg.DEFAULT_PW || (email && pw.toLowerCase() === String(email).toLowerCase())) {
    throw new HttpError(400, 'Choose a different temporary password.');
  }
  return pw;
}

// Validate the body of POST /api/admin/admins.
export function cleanNewAdmin(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Send the admin details as a JSON object.');
  const name = text(b.name, 'admin name', 80);
  if (!name) throw new HttpError(400, 'Enter the admin name.');
  const email = text(b.email, 'admin email', 120).toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (typeof b.role !== 'string' || !isRole(b.role)) throw new HttpError(400, `Choose a role: ${ROLES.join(', ')}.`);
  const password = checkTempPassword(b.password, email);
  return { name, email, role: b.role, password };
}

/* Inside an open transaction: confirm the person making the change is STILL an active Owner, and hold a share lock
   on their row until the transaction ends, so a concurrent demotion cannot slip in between the check and the change. */
export async function assertActorIsOwner(client, actorId) {
  const { rows } = await client.query('SELECT role, active FROM admins WHERE id = $1 FOR SHARE', [actorId]);
  const a = rows[0];
  if (!a || a.active === false || a.role !== 'owner') throw new HttpError(403, 'You do not have permission to do that.');
}

/* ---------- secrets in audit details (used when writing AND when reading the audit log) ---------- */

// A key whose name suggests a secret, at any depth.
export const SENSITIVE_KEY = /pass|secret|token|hash|authoriz|cookie|api[-_]?key|private[-_]?key|credential|session|signature/i;
// A value that LOOKS like a secret even under an innocent key: this app's password hash (salt:hash), a signed token (body.signature), or a long hex digest.
const SECRET_VALUE = [/^[0-9a-f]{32}:[0-9a-f]{128}$/i, /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}(\.[A-Za-z0-9_-]{8,})?$/, /^[0-9a-f]{64,}$/i];
const MAX_DEPTH = 8;

// True if any key, at any depth, looks like a secret (or the value is nested too deeply to check).
export function containsSecretKey(v, depth = 0) {
  if (v === null || typeof v !== 'object') return false;
  if (depth >= MAX_DEPTH) return true;
  if (Array.isArray(v)) return v.some(x => containsSecretKey(x, depth + 1));
  return Object.keys(v).some(k => SENSITIVE_KEY.test(k) || containsSecretKey(v[k], depth + 1));
}

// A safe copy of an audit detail for the browser: secret-looking keys and values are replaced, at every depth.
export function redactDetail(v, depth = 0) {
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return v;
  if (typeof v === 'string') return SECRET_VALUE.some(re => re.test(v)) ? '[redacted]' : v;
  if (typeof v !== 'object') return '[unsupported]';
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(v)) return v.map(x => redactDetail(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === '__proto__') continue;
    out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redactDetail(x, depth + 1);
  }
  return out;
}

/* Record an admin-management action. Runs on the same client, so it commits or rolls back together with the change.
   `detail` may hold things like { role }, never a password. */
export async function writeAudit(client, actor, action, target, detail = {}) {
  if (containsSecretKey(detail)) {
    throw new Error('Audit details must never contain passwords or secrets.');
  }
  await client.query(
    `INSERT INTO admin_audit (actor_id, actor_email, action, target_id, target_email, detail, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [actor.id, actor.email, action, target.id, target.email, JSON.stringify(detail), Date.now()]
  );
}

/* ---------- Stage 3b: change an admin, reset their password ---------- */

// One lock key for every admin-management change, so two Owners changing accounts at the same moment run one after the other.
// (scripts/create-admin.js uses its own key, 727001.)
export const ADMIN_CHANGE_LOCK = 727002;

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
export function cleanAdminId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, 'That is not a valid admin id.');
  return id;
}

// Validate the body of PATCH /api/admin/admins/[id]. Only name, role and active can change (email cannot).
export function cleanAdminPatch(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Send the changes as a JSON object.');
  const allowed = ['name', 'role', 'active'];
  const unknown = Object.keys(b).filter(k => !allowed.includes(k));
  if (unknown.length) throw new HttpError(400, `You can only change: ${allowed.join(', ')}.`);
  const out = {};
  if ('name' in b) {
    const name = text(b.name, 'admin name', 80);
    if (!name) throw new HttpError(400, 'Enter the admin name.');
    out.name = name;
  }
  if ('role' in b) {
    if (typeof b.role !== 'string' || !isRole(b.role)) throw new HttpError(400, `Choose a role: ${ROLES.join(', ')}.`);
    out.role = b.role;
  }
  if ('active' in b) {
    if (typeof b.active !== 'boolean') throw new HttpError(400, 'Active must be true or false.');
    out.active = b.active;
  }
  if (!Object.keys(out).length) throw new HttpError(400, 'Send at least one thing to change: name, role or active.');
  return out;
}

// Validate the body of POST /api/admin/admins/[id]/password (format only; the email check happens once the account is loaded).
export function cleanPasswordBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Send the new temporary password as a JSON object.');
  return checkTempPassword(b.password, null);
}

/* Start of every Stage 3b transaction: take the shared lock, then confirm the actor is still an active Owner. */
export async function beginAdminChange(client, actorId) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_CHANGE_LOCK]);
  await assertActorIsOwner(client, actorId);
}

/* Last-Owner protection. Locks every active Owner row, and after the change confirms at least one active Owner remains.
   If not, the caller's transaction is rolled back with 409. */
export async function lockActiveOwners(client) {
  await client.query(`SELECT id FROM admins WHERE role = 'owner' AND active = TRUE ORDER BY id FOR UPDATE`);
}
export async function assertOwnerRemains(client) {
  const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM admins WHERE role = 'owner' AND active = TRUE`);
  if (!rows[0] || rows[0].n < 1) throw new HttpError(409, 'There must always be at least one active Owner.');
}

/* ---------- Stage 3c-1: read-only audit log ---------- */

// Every action name the admin routes write to admin_audit. scripts/check-routes.js fails if this list and the routes drift apart.
export const AUDIT_ACTIONS = ['admin.create', 'admin.role_change', 'admin.disable', 'admin.enable', 'admin.rename', 'admin.password_reset'];
export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;

const once = (sp, key) => {
  const all = sp.getAll(key);
  if (all.length > 1) throw new HttpError(400, `Send ${key} only once.`);
  return all.length ? all[0] : null;
};

// Validate the query string of GET /api/admin/audit. Unknown parameters are ignored.
export function cleanAuditQuery(sp) {
  let limit = AUDIT_DEFAULT_LIMIT, before = null, action = null, target = null;
  const l = once(sp, 'limit');
  if (l !== null) {
    if (!/^\d{1,3}$/.test(l) || Number(l) < 1 || Number(l) > AUDIT_MAX_LIMIT) throw new HttpError(400, `limit must be a whole number from 1 to ${AUDIT_MAX_LIMIT}.`);
    limit = Number(l);
  }
  const b = once(sp, 'before');
  if (b !== null) {
    if (!/^\d{1,15}$/.test(b) || Number(b) < 1) throw new HttpError(400, 'before must be a positive whole number.');
    before = Number(b);
  }
  const a = once(sp, 'action');
  if (a !== null) {
    if (!AUDIT_ACTIONS.includes(a)) throw new HttpError(400, `action must be one of: ${AUDIT_ACTIONS.join(', ')}.`);
    action = a;
  }
  const t = once(sp, 'target');
  if (t !== null) target = cleanAdminId(t);
  return { limit, before, action, target };
}

// The shape sent to the browser for one audit row. Details are redacted at every depth.
export const auditOut = r => ({
  id: Number(r.id),
  at: Number(r.created_at),
  action: r.action,
  actor: { id: r.actor_id, email: r.actor_email },
  target: { id: r.target_id, email: r.target_email },
  detail: redactDetail(r.detail)
});
