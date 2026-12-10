
import pool from './postgres.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import cfg from './config.js';
import * as auth from './auth.js';
import { HttpError } from './http.js';
import { sendMail } from './mail.js';
import { can, permissionsFor, isRole, ROLE_LABELS } from './permissions.js';

export async function categoryNames(client = pool) {
  const { rows } = await client.query('SELECT name FROM categories ORDER BY position, name');
  return rows.map(r => r.name);
}

export async function assertCategory(name) {
  if (!(await categoryNames()).includes(name)) {
    throw new HttpError(400, 'Unknown category. Create it first under Categories.');
  }
}
export const STATUSES = ['published', 'draft', 'archived'];
export const ORDER_STATUSES = ['pending_payment', 'placed', 'processing', 'shipped', 'delivered', 'cancelled'];
export const PAYMENTS = ['UPI', 'Credit / debit card', 'Net banking', 'Cash on delivery'];
export const ADMIN_PAYMENTS = ['Cash', 'UPI', 'Credit / debit card', 'Net banking', 'Cash on delivery'];

export const str = (v, max) =>
  String(v == null ? '' : v).trim().slice(0, max);

export const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

const slug = s =>
  s.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90) || 'product';

const imgPath = f =>
  (/^(https?:|\/)/.test(f) ? f : '/uploads/products/' + f);

/* ---------- shapes sent to the browsers ---------- */

export const productOut = p => ({
  id: p.id,
  handle: p.handle,
  name: p.name,
  description: p.description || '',
  sku: p.sku || '',
  category: p.category,
  price: Number(p.price),
  mrp: Number(p.mrp) || 0,
  stock: p.stock,
  status: p.status,
  isNew: !!p.isNew,
  bestSeller: !!p.bestSeller,
  trending: !!p.trending,
  aspect: Number(p.aspect) || 0,
  images: (p.images || []).map(imgPath),
  available: p.status === 'published' && p.stock !== 0,
  lowStock: p.stock !== null && p.stock > 0 && p.stock <= 5,
  createdAt: p.createdAt
});

export const userOut = u => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone || '',
  altPhone: u.altPhone || '',
  gender: u.gender || '',
  birthday: u.birthday || '',
  location: u.location || '',
  createdAt: u.createdAt
});

export const adminOut = a => ({
  name: a.name,
  email: a.email,
  mustChange: !!a.mustChange,
  // Added for roles. Older admin panels simply ignore these fields.
  role: a.role || null,
  roleLabel: ROLE_LABELS[a.role] || '',
  permissions: permissionsFor(a.role)
});

/* ---------- database row converters ---------- */

function adminFromRow(row) {
  if (!row) return null;

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password,
    mustChange: !!row.must_change,
    role: isRole(row.role) ? row.role : null,   // unknown/missing role => no access
    active: row.active !== false,
    createdAt: Number(row.created_at)
  };
}

function productFromRow(row) {
  if (!row) return null;

  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    description: row.description || '',
    sku: row.sku || '',
    category: row.category,
    price: Number(row.price),
    mrp: Number(row.mrp) || 0,
    stock: row.stock === null ? null : Number(row.stock),
    status: row.status,
    isNew: !!row.is_new,
    bestSeller: !!row.best_seller,
    trending: !!row.trending,
    aspect: Number(row.aspect) || 0,
    images: row.images || [],
    createdAt: Number(row.created_at)
  };
}

/* ---------- auth guards ---------- */

export async function requireUser(req) {
  const t = auth.fromRequest(req);

  if (!t || t.role !== 'user') {
    throw new HttpError(401, 'Please sign in');
  }

  const result = await pool.query(
    `SELECT id, name, email, created_at
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [t.sub]
  );

  const row = result.rows[0];

  if (!row) {
    throw new HttpError(401, 'Please sign in');
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: Number(row.created_at)
  };
}

export async function adminSession(req) {
  const t = auth.fromRequest(req);

  if (!t || t.role !== 'admin') {
    throw new HttpError(401, 'Admin sign in required');
  }

  const result = await pool.query(
    `SELECT
       s.id AS session_id,
       s.admin_id,
       s.created_at AS session_created_at,
       s.exp,
       a.id,
       a.name,
       a.email,
       a.password,
       a.must_change,
       a.role,
       a.active,
       a.created_at
     FROM sessions s
     JOIN admins a ON a.id = s.admin_id
     WHERE s.id = $1
       AND s.exp > $2
     LIMIT 1`,
    [t.sid, Date.now()]
  );

  const row = result.rows[0];

  if (!row) {
    throw new HttpError(
      401,
      'Your session has ended. Please sign in again.'
    );
  }

  if (row.active === false) {
    // A disabled admin is signed out everywhere.
    await pool.query('DELETE FROM sessions WHERE admin_id = $1', [row.admin_id]);
    throw new HttpError(401, 'This admin account has been disabled.');
  }

  return {
    admin: adminFromRow(row),
    session: {
      id: row.session_id,
      adminId: row.admin_id,
      createdAt: Number(row.session_created_at),
      exp: Number(row.exp)
    }
  };
}

const DEFAULT_PW_MESSAGE = 'Please change the default admin password first.';

// Any signed-in, active admin of any role (used for /me, own password, logout).
export async function requireAnyAdmin(req, allowMustChange) {
  const { admin } = await adminSession(req);

  if (admin.mustChange && !allowMustChange) {
    throw new HttpError(403, DEFAULT_PW_MESSAGE);
  }

  return admin;
}

// Signed-in admin whose role has the named permission, e.g. requirePermission(req, 'orders.write').
export async function requirePermission(req, permission) {
  const admin = await requireAnyAdmin(req, false);

  if (!can(admin.role, permission)) {
    throw new HttpError(403, 'You do not have permission to do that.');
  }

  return admin;
}

/* Legacy guard kept so every existing route still works while routes are moved to requirePermission().
   It now FAILS CLOSED: only an Owner passes. Any route not yet converted is Owner-only, never open to other roles. */
export async function requireAdmin(req, allowMustChange) {
  const admin = await requireAnyAdmin(req, allowMustChange);

  if (admin.role !== 'owner') {
    throw new HttpError(403, 'You do not have permission to do that.');
  }

  return admin;
}

/* ---------- rate limits ---------- */

const G = globalThis;

const lockouts = (G.__rvLock ||= new Map());
const attempts = (G.__rvAttempts ||= new Map());
const forgotLimit = (G.__rvForgot ||= new Map());

export const lockCheck = key => {
  const l = lockouts.get(key);

  if (l && l.until > Date.now()) {
    throw new HttpError(
      429,
      'Too many failed attempts. Try again in ' +
      Math.ceil((l.until - Date.now()) / 60000) +
      ' minutes.'
    );
  }
};

export const lockFail = key => {
  const l = lockouts.get(key) || { n: 0, until: 0 };

  l.n++;

  if (l.n >= 5) {
    l.until = Date.now() + 15 * 60e3;
    l.n = 0;
  }

  lockouts.set(key, l);
};

export const lockClear = key =>
  (key ? lockouts.delete(key) : lockouts.clear());

export function throttle(key) {
  const now = Date.now();
  const a = (attempts.get(key) || [])
    .filter(t => now - t < 10 * 60e3);

  if (a.length >= 10) {
    throw new HttpError(
      429,
      'Too many attempts. Try again in a few minutes.'
    );
  }

  a.push(now);
  attempts.set(key, a);
}

export function forgotThrottle(ip) {
  const now = Date.now();
  const a = (forgotLimit.get(ip) || [])
    .filter(t => now - t < 3600e3);

  if (a.length >= 5) {
    throw new HttpError(
      429,
      'Too many requests. Try again in an hour.'
    );
  }

  a.push(now);
  forgotLimit.set(ip, a);
}

/* ---------- products ---------- */

export function cleanProduct(b, old) {
  const o = old || {};

  const name = str(
    b.name != null ? b.name : o.name,
    160
  );

  if (!name) {
    throw new HttpError(400, 'Product name is required');
  }

  const category = b.category != null
    ? b.category
    : o.category;

  if (!category || typeof category !== 'string' || category.length > 40) {
    throw new HttpError(400, 'Choose a category');
  }

  const price = Math.round(
    num(b.price != null ? b.price : o.price, 0)
  );

  if (!(price > 0)) {
    throw new HttpError(
      400,
      'Sale price must be greater than 0'
    );
  }

  const mrp = Math.round(
    num(b.mrp != null ? b.mrp : o.mrp, 0)
  ) || 0;

  if (mrp && mrp < price) {
    throw new HttpError(
      400,
      'MRP cannot be lower than the sale price'
    );
  }

  const status = b.status != null
    ? b.status
    : (o.status || 'published');

  if (!STATUSES.includes(status)) {
    throw new HttpError(400, 'Invalid status');
  }

  let stock = b.stock !== undefined
    ? b.stock
    : o.stock;

  stock = (
    stock === null ||
    stock === '' ||
    stock === undefined
  )
    ? null
    : Math.max(0, Math.floor(num(stock, 0)));

  let images = b.images !== undefined
    ? b.images
    : (o.images || []);

  if (!Array.isArray(images)) {
    throw new HttpError(400, 'images must be a list');
  }

  images = images
    .slice(0, 10)
    .map(i =>
      String(i).replace(/^\/uploads\/products\//, '')
    )
    .filter(i =>
      /^[\w.\-]+$/.test(i) || /^https?:\/\//.test(i)
    );

  if (status === 'published' && !images.length) {
    throw new HttpError(
      400,
      'Add at least one photo before publishing'
    );
  }

  return {
    name,
    category,
    price,
    mrp,
    status,
    stock,
    images,
    description: b.description !== undefined
      ? String(b.description).slice(0, 8000)
      : (o.description || ''),
    sku: b.sku !== undefined
      ? str(b.sku, 40)
      : (o.sku || ''),
    isNew: b.isNew !== undefined
      ? !!b.isNew
      : (o.isNew !== undefined ? o.isNew : true),
    bestSeller: b.bestSeller !== undefined ? !!b.bestSeller : !!o.bestSeller,
    trending: b.trending !== undefined ? !!b.trending : !!o.trending,
    aspect: num(b.aspect !== undefined ? b.aspect : o.aspect, 0)
  };
}

export async function uniqueHandle(name, exceptId) {
  const base = slug(name);
  let handle = base;
  let n = 2;

  while (true) {
    const result = await pool.query(
      `SELECT id
       FROM products
       WHERE handle = $1
         AND ($2::text IS NULL OR id <> $2)
       LIMIT 1`,
      [handle, exceptId || null]
    );

    if (!result.rows.length) {
      return handle;
    }

    handle = base + '-' + n++;
  }
}

/* ---------- checkout ---------- */

/* Looks a promo code up in the database and checks it can be used now.
   Pass subtotal to also check the minimum order; leave it out when only checking the code itself. */
export async function checkPromo(code, subtotal, client = pool) {
  const c = String(code || '').trim().toUpperCase();
  const bad = () => new HttpError(400, 'That code isn’t valid');
  if (!c) throw bad();
  const { rows } = await client.query('SELECT code, percent, min_order, max_uses, expires_at, active FROM promo_codes WHERE code = $1', [c]);
  const p = rows[0];
  if (!p || !p.active) throw bad();
  if (p.expires_at != null && Number(p.expires_at) < Date.now()) throw new HttpError(400, 'That code has expired');
  if (p.max_uses != null) {
    const u = await client.query("SELECT COUNT(*)::int AS n FROM orders WHERE promo = $1 AND status <> 'cancelled'", [c]);
    if (u.rows[0].n >= p.max_uses) throw new HttpError(400, 'That code has been fully used');
  }
  if (subtotal != null && subtotal < p.min_order) {
    throw new HttpError(400, 'This code needs an order of at least ₹' + p.min_order.toLocaleString('en-IN'));
  }
  return { code: p.code, percent: p.percent, minOrder: p.min_order };
}

export async function quote(items, promoCode, client = pool) {
  if (!Array.isArray(items) || !items.length) {
    throw new HttpError(400, 'Your cart is empty');
  }

  const lines = [];
  let subtotal = 0;

  for (const it of items.slice(0, 50)) {
    const result = await client.query(
      `SELECT id, handle, name, description, sku, category,
              price, mrp, stock, status, is_new, best_seller, trending, aspect, images, created_at
       FROM products
       WHERE id = $1
       LIMIT 1 FOR UPDATE`,
      [it.productId]
    );

    const p = productFromRow(result.rows[0]);
    const qty = Math.floor(num(it.qty, 0));

    if (!p || p.status !== 'published') {
      throw new HttpError(
        409,
        'A product in your cart is no longer available'
      );
    }

    if (qty < 1 || qty > 20) {
      throw new HttpError(400, 'Invalid quantity');
    }

    if (p.stock !== null && p.stock < qty) {
      throw new HttpError(
        409,
        p.stock === 0
          ? `“${p.name}” is sold out`
          : `Only ${p.stock} left of “${p.name}”`
      );
    }

    lines.push({
      product: p,
      qty,
      size: str(it.size, 20),
      price: p.price
    });

    subtotal += p.price * qty;
  }

  const percent = promoCode ? (await checkPromo(promoCode, subtotal, client)).percent : 0;

  const discount = Math.round(subtotal * percent / 100);

  const shipping =
    subtotal > cfg.FREE_SHIPPING_ABOVE
      ? 0
      : cfg.SHIPPING_FEE;

  return {
    lines,
    subtotal,
    discount,
    shipping,
    total: subtotal - discount + shipping,
    percent
  };
}

/* ---------- photo upload ---------- */

export function saveDataUrl(dataUrl) {
  const m = /^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/
    .exec(dataUrl || '');

  if (!m) {
    throw new HttpError(
      400,
      'Upload a PNG, JPG, WebP or GIF image'
    );
  }

  const buf = Buffer.from(m[3], 'base64');

  if (buf.length > 8 * 1024 * 1024) {
    throw new HttpError(413, 'Image is larger than 8 MB');
  }

  const file =
    crypto.randomBytes(10).toString('hex') +
    '.' +
    (m[2] === 'jpeg' ? 'jpg' : m[2]);

  const dir = path.join(cfg.UPLOAD_DIR, 'products');

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), buf);

  return file;
}

/* ---------- password reset ---------- */

const sha = t =>
  crypto.createHash('sha256').update(t).digest('hex');

export const RESET_MIN = 30;

export const RESET_SENT = {
  ok: true,
  message:
    'If that email is registered, a reset link is on its way. It is valid for ' +
    RESET_MIN +
    ' minutes.'
};

export async function startReset(kind, account, link) {
  // Remove expired reset records.
  await pool.query(
    `DELETE FROM resets
     WHERE exp <= $1`,
    [Date.now()]
  );

  // Keep only one active reset link per account and account type.
  await pool.query(
    `DELETE FROM resets
     WHERE account_id = $1
       AND kind = $2`,
    [account.id, kind]
  );

  const token = crypto.randomBytes(32).toString('hex');

  await pool.query(
    `INSERT INTO resets (hash, kind, account_id, exp)
     VALUES ($1, $2, $3, $4)`,
    [
      sha(token),
      kind,
      account.id,
      Date.now() + RESET_MIN * 60e3
    ]
  );

  await sendMail({
    to: account.email,
    subject: 'Reset your RAREVO password',
    text:
      `Hi ${account.name},\n\n` +
      `We received a request to reset your RAREVO ` +
      `${kind === 'admin' ? 'admin ' : ''}password.\n` +
      `Open this link within ${RESET_MIN} minutes to choose a new one:\n\n` +
      `${link(token)}\n\n` +
      `If you didn't ask for this, you can ignore this email - ` +
      `your password stays the same.\n`
  });
}

export async function takeReset(kind, token) {
  const h = sha(String(token || ''));

  const result = await pool.query(
    `DELETE FROM resets
     WHERE hash = $1
       AND kind = $2
       AND exp > $3
     RETURNING hash, kind, account_id, exp`,
    [h, kind, Date.now()]
  );

  const row = result.rows[0];

  if (!row) {
    throw new HttpError(
      400,
      'This reset link is invalid or has expired. Please request a new one.'
    );
  }

  return {
    hash: row.hash,
    kind: row.kind,
    id: row.account_id,
    exp: Number(row.exp)
  };
}
