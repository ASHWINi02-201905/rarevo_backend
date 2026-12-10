/* Offline check of the role rules. Needs no database and no network.  Usage: node scripts/test-permissions.js */
import fs from 'node:fs';
import { ROLES, can, permissionsFor, isRole } from '../lib/permissions.js';

let failed = 0;
const check = (name, ok) => { console.log((ok ? 'PASS  ' : 'FAIL  ') + name); if (!ok) failed++; };

// expected[permission] = roles that MAY do it
const expected = {
  'products.read':     ['owner', 'admin', 'order_manager', 'product_manager'],
  'products.write':    ['owner', 'admin', 'product_manager'],
  'categories.read':   ['owner', 'admin', 'product_manager'],
  'categories.manage': ['owner', 'admin', 'product_manager'],
  'uploads.write':     ['owner', 'admin', 'product_manager'],
  'orders.read':       ['owner', 'admin', 'order_manager'],
  'orders.write':      ['owner', 'admin', 'order_manager'],
  'customers.read':    ['owner', 'admin'],
  'stats.read':        ['owner', 'admin'],
  'discounts.read':    ['owner', 'admin'],
  'discounts.manage':  ['owner', 'admin'],
  'settings.manage':   ['owner', 'admin'],
  'admins.manage':     ['owner']
};

for (const [perm, roles] of Object.entries(expected))
  for (const role of ROLES)
    check(`${role} ${roles.includes(role) ? 'CAN' : 'CANNOT'} ${perm}`, can(role, perm) === roles.includes(role));

check('roles list is exactly the four agreed roles', JSON.stringify(ROLES) === JSON.stringify(['owner', 'admin', 'order_manager', 'product_manager']));
check('no role has a permission outside the table', ROLES.every(r => permissionsFor(r).every(p => p in expected)));
check('unknown role is denied everything', Object.keys(expected).every(p => !can('superuser', p) && !can(null, p) && !can(undefined, p) && !can('', p)));
check('unknown permission is denied, even for owner', !can('owner', 'anything.else') && !can('owner', undefined));
check('isRole rejects junk', !isRole('Owner') && !isRole('admin ') && !isRole(null) && isRole('owner'));
const copy = permissionsFor('owner'); copy.length = 0;
check('changing a returned list cannot change the rules', can('owner', 'admins.manage'));

// static checks of the schema and guards (text only)
const sql = fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
check('schema adds admins.role with a CHECK', /ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner'\s+CHECK/.test(sql));
check('schema switches the default role to admin after backfill', /ALTER COLUMN role SET DEFAULT 'admin'/.test(sql));
check('schema adds admins.active', /ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE/.test(sql));
check('schema creates admin_audit', /CREATE TABLE IF NOT EXISTS admin_audit/.test(sql));
check('schema has no DROP / DELETE / TRUNCATE', !/\b(DROP|TRUNCATE)\b/i.test(sql) && !/^\s*DELETE\b/im.test(sql));

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
