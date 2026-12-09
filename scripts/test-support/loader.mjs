/* Test-only module hooks: lets the real route files run without Next.js, the pg package or a database.
   '@/x' -> project root, 'pg' and 'next/server' -> tiny stand-ins. Used only by scripts/test-admin-auth.js. */
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = process.cwd();
const asModule = src => 'data:text/javascript,' + encodeURIComponent(src);

const PG = asModule(`export default {
  types: { setTypeParser() {} },
  Pool: class { on() {} query(...a) { return globalThis.__fakeDb.query(...a); } async connect() { if (globalThis.__fakeDb && globalThis.__fakeDb.connect) return globalThis.__fakeDb.connect(); throw new Error('no real database in offline tests'); } async end() {} }
};`);

const NEXT = asModule(`export class NextResponse {
  static json(body, init = {}) { return { status: init.status || 200, body }; }
}`);

export async function resolve(specifier, context, next) {
  if (specifier === 'pg') return { url: PG, shortCircuit: true };
  if (specifier === 'next/server') return { url: NEXT, shortCircuit: true };
  if (specifier.startsWith('@/')) return { url: pathToFileURL(path.join(ROOT, specifier.slice(2))).href, shortCircuit: true };
  return next(specifier, context);
}
