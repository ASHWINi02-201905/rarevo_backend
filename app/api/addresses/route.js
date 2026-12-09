import crypto from 'node:crypto';
import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser } from '@/lib/store.js';
import { ADDRESS_COLS, MAX_ADDRESSES, addressOut, cleanAddress } from '@/lib/addresses.js';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => {
  const u = await requireUser(req);
  const { rows } = await pool.query(
    `SELECT ${ADDRESS_COLS} FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at`, [u.id]);
  return { addresses: rows.map(addressOut) };
});

export const POST = route(async ({ req }) => {
  const u = await requireUser(req);
  const b = await readJson(req, 10e3);
  const a = cleanAddress(b);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialise changes per customer so the "default" flag can't end up on two addresses.
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [u.id]);
    const n = Number((await client.query('SELECT COUNT(*) AS n FROM addresses WHERE user_id = $1', [u.id])).rows[0].n);
    if (n >= MAX_ADDRESSES) throw new HttpError(400, `You can save up to ${MAX_ADDRESSES} addresses. Delete one first.`);
    const makeDefault = n === 0 || b.makeDefault === true;
    if (makeDefault) await client.query('UPDATE addresses SET is_default = FALSE WHERE user_id = $1', [u.id]);
    const id = 'a' + crypto.randomUUID();
    await client.query(
      `INSERT INTO addresses (id, user_id, name, phone, line, city, state, pin, kind, is_default, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, u.id, a.name, a.phone, a.line, a.city, a.state, a.pin, a.kind, makeDefault, Date.now()]);
    const { rows } = await client.query(`SELECT ${ADDRESS_COLS} FROM addresses WHERE id = $1`, [id]);
    await client.query('COMMIT');
    return { address: addressOut(rows[0]) };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});
