import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requirePermission, categoryNames, str } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

// List categories with how many products each has.
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'categories.read');
  const { rows } = await pool.query(
    `SELECT c.name, COUNT(p.id)::int AS products FROM categories c
     LEFT JOIN products p ON p.category = c.name GROUP BY c.name, c.position ORDER BY c.position, c.name`);
  return { categories: rows };
});

// Create a category.
export const POST = route(async ({ req }) => {
  await requirePermission(req, 'categories.manage');
  const b = await readJson(req, 2e3);
  const name = str(b.name, 40).replace(/\s+/g, ' ');
  if (name.length < 2) throw new HttpError(400, 'Enter a category name (at least 2 letters)');
  if (/['"<>\\&]/.test(name)) throw new HttpError(400, 'Category names cannot contain quotes or < > & \\');
  const existing = await categoryNames();
  if (existing.some(n => n.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'That category already exists');
  await pool.query('INSERT INTO categories (name, position, created_at) VALUES ($1, $2, $3)', [name, existing.length + 1, Date.now()]);
  return { categories: await categoryNames() };
});

// Delete an empty category.
export const DELETE = route(async ({ req }) => {
  await requirePermission(req, 'categories.manage');
  const b = await readJson(req, 2e3);
  const name = str(b.name, 40);
  const used = await pool.query('SELECT COUNT(*)::int AS n FROM products WHERE category = $1', [name]);
  if (used.rows[0].n) throw new HttpError(409, `Move or delete the ${used.rows[0].n} product(s) in "${name}" first`);
  const r = await pool.query('DELETE FROM categories WHERE name = $1', [name]);
  if (!r.rowCount) throw new HttpError(404, 'Category not found');
  return { categories: await categoryNames() };
});
