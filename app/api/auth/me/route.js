import { route, readJson, HttpError } from '@/lib/http.js';
import pool from '@/lib/postgres.js';
import { requireUser, userOut, str } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

const COLS = `id, name, email, phone, alt_phone AS "altPhone", gender, birthday, location, created_at AS "createdAt"`;
const read = async id => (await pool.query(`SELECT ${COLS} FROM users WHERE id = $1`, [id])).rows[0];
const GENDERS = ['', 'Female', 'Male', 'Other'];

export const GET = route(async ({ req }) => {
  const u = await requireUser(req);
  return { user: userOut(await read(u.id)) };
});

// Update the signed-in customer's profile. Email can't be changed here.
export const PATCH = route(async ({ req }) => {
  const u = await requireUser(req);
  const b = await readJson(req, 10e3);
  const cur = await read(u.id);
  const name = b.name === undefined ? cur.name : str(b.name, 80);
  const phone = b.phone === undefined ? cur.phone : str(b.phone, 15).replace(/[\s-]/g, '');
  const altPhone = b.altPhone === undefined ? cur.altPhone : str(b.altPhone, 15).replace(/[\s-]/g, '');
  const gender = b.gender === undefined ? cur.gender : str(b.gender, 10);
  const birthday = b.birthday === undefined ? cur.birthday : str(b.birthday, 10);
  const location = b.location === undefined ? cur.location : str(b.location, 80);
  if (!name) throw new HttpError(400, 'Name is required');
  if (phone && !/^[6-9][0-9]{9}$/.test(phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number');
  if (altPhone && !/^[6-9][0-9]{9}$/.test(altPhone)) throw new HttpError(400, 'Enter a valid 10-digit alternate mobile number');
  if (!GENDERS.includes(gender)) throw new HttpError(400, 'Choose a valid gender option');
  if (birthday && (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || Number.isNaN(Date.parse(birthday)) || Date.parse(birthday) > Date.now())) {
    throw new HttpError(400, 'Enter a valid date of birth');
  }
  await pool.query(
    'UPDATE users SET name=$1, phone=$2, alt_phone=$3, gender=$4, birthday=$5, location=$6 WHERE id=$7',
    [name, phone, altPhone, gender, birthday, location, u.id]
  );
  return { user: userOut(await read(u.id)) };
});
