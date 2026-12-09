import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';
import { ADDRESS_COLS, addressOut, cleanAddress } from '@/lib/addresses.js';
export const dynamic = 'force-dynamic';

// Edit an address, or make it the default (send { makeDefault: true } on its own).
export const PATCH = route(async ({ req, params }) => {
  const u = await requireUser(req);
  const b = await readJson(req, 10e3);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [u.id]);
    const found = await client.query('SELECT * FROM addresses WHERE id = $1 AND user_id = $2', [params.id, u.id]);
    const cur = found.rows[0];
    if (!cur) throw new HttpError(404, 'Address not found');
    const onlyDefault = Object.keys(b).length === 1 && b.makeDefault === true;
    if (!onlyDefault) {
      const a = cleanAddress({ ...{ name: cur.name, phone: cur.phone, line: cur.line, city: cur.city, state: cur.state, pin: cur.pin, kind: cur.kind }, ...b });
      await client.query(
        'UPDATE addresses SET name=$1, phone=$2, line=$3, city=$4, state=$5, pin=$6, kind=$7 WHERE id=$8',
        [a.name, a.phone, a.line, a.city, a.state, a.pin, a.kind, params.id]);
    }
    if (b.makeDefault === true) {
      await client.query('UPDATE addresses SET is_default = (id = $2) WHERE user_id = $1', [u.id, params.id]);
    }
    const { rows } = await client.query(`SELECT ${ADDRESS_COLS} FROM addresses WHERE id = $1`, [params.id]);
    await client.query('COMMIT');
    return { address: addressOut(rows[0]) };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

export const DELETE = route(async ({ req, params }) => {
  const u = await requireUser(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [u.id]);
    const del = await client.query('DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING is_default', [params.id, u.id]);
    if (!del.rows.length) throw new HttpError(404, 'Address not found');
    // If the default one was removed, the oldest remaining address becomes the default.
    if (del.rows[0].is_default) {
      await client.query(
        `UPDATE addresses SET is_default = TRUE WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY created_at LIMIT 1)`, [u.id]);
    }
    await client.query('COMMIT');
    return { ok: true };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});
