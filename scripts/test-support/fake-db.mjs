/* In-memory stand-in for the database, used only by the offline tests. It understands exactly the SQL the admin code
   runs and throws on anything else, so a changed query shows up as a test failure. It supports BEGIN / COMMIT /
   ROLLBACK, so tests can prove that a failed step leaves nothing half-saved. */
const norm = s => s.replace(/\s+/g, ' ').trim();

export function createFakeDb() {
  const db = { admins: [], sessions: [], resets: [], audit: [] };
  const hooks = { onActorCheck: null, afterAdminUpdate: null, afterOwnerLookup: null, failAuditInsert: false, queries: [] };
  let auditId = 0;
  const rows = r => ({ rows: r, rowCount: r.length });
  const uniq = (email, exceptId) => db.admins.some(a => a.email.toLowerCase() === String(email).toLowerCase() && a.id !== exceptId);
  const dupError = () => Object.assign(new Error('duplicate key value violates unique constraint "admins_email_key"'), { code: '23505' });
  const listRow = a => ({ id: a.id, name: a.name, email: a.email, role: a.role, active: a.active, mustChange: a.must_change, createdAt: a.created_at });

  async function run(sqlRaw, p = [], tx) {
    const sql = norm(sqlRaw);
    hooks.queries.push(sql);
    let m;
    if (sql === 'BEGIN') { tx.snap = { admins: db.admins.map(r => ({ r, c: { ...r } })), sessions: db.sessions.map(r => ({ r, c: { ...r } })), resets: db.resets.slice(), audit: db.audit.slice() }; return rows([]); }
    if (sql === 'COMMIT') { tx.snap = null; return rows([]); }
    if (sql === 'ROLLBACK') {
      if (tx.snap) {
        const back = list => list.map(x => Object.assign(x.r, x.c));
        db.admins = back(tx.snap.admins); db.sessions = back(tx.snap.sessions); db.resets = tx.snap.resets; db.audit = tx.snap.audit; tx.snap = null;
      }
      return rows([]);
    }
    if (/^SELECT pg_advisory_xact_lock\(\$1\)$/.test(sql)) return rows([{}]);
    if (/^SELECT COUNT\(\*\)::int AS n FROM admins$/.test(sql)) return rows([{ n: db.admins.length }]);

    // create-admin script
    if (/^INSERT INTO admins \(id, name, email, password, must_change, role, created_at\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7\)$/.test(sql)) {
      if (uniq(p[2])) throw dupError();
      db.admins.push({ id: p[0], name: p[1], email: p[2], password: p[3], must_change: p[4], role: p[5], active: true, created_at: p[6] });
      return rows([]);
    }
    // admin management
    if (/^SELECT role, active FROM admins WHERE id = \$1 FOR SHARE$/.test(sql)) {
      if (hooks.onActorCheck) hooks.onActorCheck();
      const a = db.admins.find(x => x.id === p[0]); return rows(a ? [{ role: a.role, active: a.active }] : []);
    }
    if (/^SELECT id, name, email, role, active, must_change AS "mustChange", created_at AS "createdAt" FROM admins ORDER BY created_at, id$/.test(sql))
      return rows([...db.admins].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1)).map(listRow));
    if (/^SELECT 1 FROM admins WHERE lower\(email\) = \$1 LIMIT 1$/.test(sql)) return rows(uniq(p[0]) ? [{ '?column?': 1 }] : []);
    if (/^INSERT INTO admins \(id, name, email, password, must_change, role, active, created_at\) VALUES \(\$1, \$2, \$3, \$4, TRUE, \$5, TRUE, \$6\) RETURNING id, name, email, role, active, must_change AS "mustChange", created_at AS "createdAt"$/.test(sql)) {
      if (uniq(p[2])) throw dupError();
      const a = { id: p[0], name: p[1], email: p[2], password: p[3], must_change: true, role: p[4], active: true, created_at: p[5] };
      db.admins.push(a); return rows([listRow(a)]);
    }
    if (/^INSERT INTO admin_audit \(actor_id, actor_email, action, target_id, target_email, detail, created_at\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6::jsonb, \$7\)$/.test(sql)) {
      if (hooks.failAuditInsert) throw new Error('simulated audit failure');
      db.audit.push({ id: ++auditId, actor_id: p[0], actor_email: p[1], action: p[2], target_id: p[3], target_email: p[4], detail: JSON.parse(p[5]), created_at: p[6] });
      return rows([]);
    }

    // Stage 3b: change an admin / reset their password
    if (/^SELECT id, name, email, role, active, must_change AS "mustChange", created_at AS "createdAt" FROM admins WHERE id = \$1 FOR UPDATE$/.test(sql)) {
      const a = db.admins.find(x => x.id === p[0]); return rows(a ? [listRow(a)] : []);
    }
    if (/^SELECT id FROM admins WHERE role = 'owner' AND active = TRUE ORDER BY id FOR UPDATE$/.test(sql))
      return rows(db.admins.filter(a => a.role === 'owner' && a.active).map(a => ({ id: a.id })));
    if (/^UPDATE admins SET name = \$1, role = \$2, active = \$3 WHERE id = \$4 RETURNING id, name, email, role, active, must_change AS "mustChange", created_at AS "createdAt"$/.test(sql)) {
      const a = db.admins.find(x => x.id === p[3]); if (!a) return rows([]);
      a.name = p[0]; a.role = p[1]; a.active = p[2];
      if (hooks.afterAdminUpdate) hooks.afterAdminUpdate();
      return rows([listRow(a)]);
    }
    if (/^SELECT COUNT\(\*\)::int AS n FROM admins WHERE role = 'owner' AND active = TRUE$/.test(sql))
      return rows([{ n: db.admins.filter(a => a.role === 'owner' && a.active).length }]);
    if (/^UPDATE admins SET password = \$1, must_change = TRUE WHERE id = \$2$/.test(sql)) {
      const a = db.admins.find(x => x.id === p[1]); if (a) { a.password = p[0]; a.must_change = true; } return rows([]);
    }
    if (/^DELETE FROM resets WHERE account_id = \$1 AND kind = 'admin'$/.test(sql)) { db.resets = db.resets.filter(r => !(r.account_id === p[0] && r.kind === 'admin')); return rows([]); }

    // Stage 3c-1: read-only audit log
    if (/^SELECT id, actor_id, actor_email, action, target_id, target_email, detail, created_at FROM admin_audit WHERE \(\$1::bigint IS NULL OR id < \$1\) AND \(\$2::text IS NULL OR action = \$2\) AND \(\$3::text IS NULL OR target_id = \$3\) ORDER BY id DESC LIMIT \$4$/.test(sql)) {
      const [before, action, target, limit] = p;
      return rows(db.audit.filter(a => (before === null || a.id < before) && (action === null || a.action === action) && (target === null || a.target_id === target))
        .sort((x, y) => y.id - x.id).slice(0, limit)
        .map(a => ({ id: a.id, actor_id: a.actor_id, actor_email: a.actor_email, action: a.action, target_id: a.target_id, target_email: a.target_email, detail: a.detail, created_at: a.created_at })));
    }

    // Stage 3c-2: admin command-line scripts (reset-admin, set-admin-email, check-admin)
    if (/^SELECT id, email, role, active FROM admins WHERE role = 'owner' AND active = TRUE ORDER BY created_at, id LIMIT 1$/.test(sql)) {
      const o = db.admins.filter(a => a.role === 'owner' && a.active).sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1))[0];
      const out = rows(o ? [{ id: o.id, email: o.email, role: o.role, active: o.active }] : []);
      if (hooks.afterOwnerLookup) hooks.afterOwnerLookup();
      return out;
    }
    if (/^SELECT id, email, role, active FROM admins ORDER BY created_at, id$/.test(sql))
      return rows([...db.admins].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1)).map(a => ({ id: a.id, email: a.email, role: a.role, active: a.active })));
    if (/^SELECT password FROM admins WHERE id = \$1$/.test(sql)) { const a = db.admins.find(x => x.id === p[0]); return rows(a ? [{ password: a.password }] : []); }
    if (/^SELECT 1 FROM admins WHERE lower\(email\) = \$1 AND id <> \$2 LIMIT 1$/.test(sql))
      return rows(db.admins.some(a => a.email.toLowerCase() === String(p[0]).toLowerCase() && a.id !== p[1]) ? [{ '?column?': 1 }] : []);
    if (/^UPDATE admins SET email = \$1, password = \$2, must_change = false WHERE id = \$3 AND role = 'owner' AND active = TRUE RETURNING id$/.test(sql)) {
      const a = db.admins.find(x => x.id === p[2] && x.role === 'owner' && x.active); if (!a) return rows([]);
      if (uniq(p[0], a.id)) throw dupError();
      a.email = p[0]; a.password = p[1]; a.must_change = false; return rows([{ id: a.id }]);
    }
    if (/^UPDATE admins SET email = \$1 WHERE id = \$2 AND role = 'owner' AND active = TRUE RETURNING id$/.test(sql)) {
      const a = db.admins.find(x => x.id === p[1] && x.role === 'owner' && x.active); if (!a) return rows([]);
      if (uniq(p[0], a.id)) throw dupError();
      a.email = p[0]; return rows([{ id: a.id }]);
    }

    // sign-in, sessions, own password, stats (same statements as the existing routes)
    if (/^SELECT id, name, email, password, must_change AS "mustChange", role, active, created_at AS "createdAt" FROM admins WHERE email = \$1/.test(sql))
      return rows(db.admins.filter(a => a.email === p[0]).map(a => ({ id: a.id, name: a.name, email: a.email, password: a.password, mustChange: a.must_change, role: a.role, active: a.active, createdAt: a.created_at })));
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
      const a = db.admins.find(x => x.id === p[1] && (!/AND active = TRUE/.test(sql) || x.active));
      if (a) { a.password = p[0]; a.must_change = false; }
      return rows(a ? [{ id: a.id }] : []);
    }
    if (/AS products,/.test(sql) && /AS revenue/.test(sql)) return rows([{ products: 1, orders: 2, customers: 3, revenue: 4 }]);
    throw new Error('Offline test did not expect this SQL: ' + sql.slice(0, 140));
  }

  const api = {
    query: (sql, p) => run(sql, p, {}),
    async connect() { const tx = {}; return { query: (sql, p) => run(sql, p, tx), release() {} }; }
  };
  return { db, hooks, api };
}
