/* Import (or update) products from a Shopify product export: a CSV file or a Google Sheets link.

   Usage:  npm run import:shopify -- <file.csv | Google Sheets link> [--dry-run]

   - One product per Shopify "Handle". Running it again updates the same products (matched by handle)
     instead of making copies; products added by hand in the admin are never touched.
   - Photos are downloaded once into UPLOAD_DIR/products, so the store does not depend on Shopify.
   - Category comes from Shopify's "Product Category", or from the title when that is empty / wrong:
     Handbags, Wallets, Dresses, Tops. Missing categories are created.
   - Shopify "Compare at price" becomes MRP (ignored when it is below the price).
     Inventory qty becomes stock. Status active = published, anything else = draft. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pool from '../lib/postgres.js';
import cfg from '../lib/config.js';

const args = process.argv.slice(2), DRY = args.includes('--dry-run'), SRC = args.find(a => !a.startsWith('--'));
if (!SRC) { console.error('Give a CSV file or a Google Sheets link'); process.exit(1); }
const IMG_DIR = path.join(cfg.UPLOAD_DIR, 'products');

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}

async function readSource(src) {
  const m = src.match(/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
  if (m) {
    const gid = (src.match(/[#&?]gid=(\d+)/) || [])[1];
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gid ? '&gid=' + gid : ''}`);
    if (!r.ok) throw new Error('Could not open the Google Sheet (share it as "Anyone with the link can view"): ' + r.status);
    return r.text();
  }
  return fs.readFileSync(src, 'utf8');
}

const textOf = html => String(html || '')
  .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"').replace(/&ndash;|&mdash;/g, '–').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

function categoryOf(p) {
  const cat = ((p['Product Category'] || '').split('>').pop() || '').trim().toLowerCase(), t = (p.Title || '').toLowerCase();
  if (/wallet|card holder|card case/.test(t) || cat === 'wallets') return 'Wallets';
  if (/\b(bag|bags|tote|clutch|satchel|hobo|bucket|sling|pouch|backpack|handbag)\b/.test(t)) return 'Handbags';
  if (/\b(crop|top|tops|shirt|blouse|tank|tee|t-shirt)\b/.test(t) || /tops|blouses|shirts/.test(cat)) return 'Tops';
  if (/dress|frock|gown|skirt|bodysuit|co-?ord|jumpsuit|outfit/.test(t) || /dresses|outfit sets|skirts/.test(cat)) return 'Dresses';
  return 'Handbags';
}

const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'product';

async function saveImage(url) {
  const ext = ((url.split('?')[0].match(/\.(jpe?g|png|webp|gif)$/i) || [])[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  const file = 'sh-' + crypto.createHash('sha1').update(url.split('?')[0]).digest('hex').slice(0, 20) + '.' + ext;
  const out = path.join(IMG_DIR, file);
  if (fs.existsSync(out)) return file;
  if (DRY) return file;
  for (let tries = 0; tries < 3; tries++) {
    try {
      const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 12 * 1024 * 1024) throw new Error('image over 12 MB');
      fs.writeFileSync(out, buf); return file;
    } catch (e) { if (tries === 2) { console.warn('  photo skipped:', url, e.message); return null; } }
  }
}

const rows = parseCsv(await readSource(SRC));
if (!rows.length || !('Handle' in rows[0])) { console.error('This is not a Shopify product export (no "Handle" column)'); process.exit(1); }
const byHandle = new Map();
for (const r of rows) { if (!r.Handle) continue; if (!byHandle.has(r.Handle)) byHandle.set(r.Handle, []); byHandle.get(r.Handle).push(r); }

if (!DRY) await pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS shopify_handle TEXT');
if (!DRY) await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS products_shopify_handle_idx ON products (shopify_handle) WHERE shopify_handle IS NOT NULL');
fs.mkdirSync(IMG_DIR, { recursive: true });

const now = Date.now(); let added = 0, updated = 0, skipped = 0, n = 0; const cats = new Set();
for (const [handle, list] of byHandle) {
  const p = list.find(r => r.Title) || list[0];
  if (!p.Title) { skipped++; continue; }
  const v = list.find(r => r['Variant Price']) || p;
  const price = Math.round(Number(v['Variant Price']) || 0);
  if (!(price > 0)) { console.warn('  skipped (no price):', p.Title); skipped++; continue; }
  let mrp = Math.round(Number(v['Variant Compare At Price']) || 0); if (mrp < price) mrp = 0;
  const qty = list.reduce((s, r) => s + (r['Variant Inventory Qty'] === '' ? 0 : Math.max(0, Number(r['Variant Inventory Qty']) || 0)), 0);
  const tracked = list.some(r => r['Variant Inventory Tracker']);
  const urls = [...new Set(list.filter(r => r['Image Src']).sort((a, b) => (+a['Image Position'] || 99) - (+b['Image Position'] || 99)).map(r => r['Image Src']))].slice(0, 10);
  const images = []; for (const u of urls) { const f = await saveImage(u); if (f) images.push(f); }
  const category = categoryOf(p); cats.add(category);
  const short = p['short description (product.metafields.custom.short_description)'] || '';
  const colour = p['Color (product.metafields.shopify.color-pattern)'] || '';
  let description = textOf(p['Body (HTML)']);
  const extra = [short && !description.includes(short) ? short : '', colour ? 'Colour: ' + colour.replace(/-/g, ' ') : ''].filter(Boolean).join('\n');
  if (extra) description = (description ? description + '\n\n' : '') + extra;
  const status = (p.Status || 'active') === 'active' && images.length ? 'published' : 'draft';
  const data = { name: p.Title.replace(/\s+/g, ' ').trim().slice(0, 160), description: description.slice(0, 8000), sku: (v['Variant SKU'] || '').slice(0, 40), category, price, mrp, stock: tracked ? qty : null, status, images };
  n++;
  if (DRY) { console.log(`${data.status.padEnd(9)} ${category.padEnd(9)} ₹${price}${mrp ? ' (MRP ₹' + mrp + ')' : ''} stock ${data.stock ?? '∞'} · ${images.length} photos · ${data.name}`); continue; }
  const old = (await pool.query('SELECT id FROM products WHERE shopify_handle=$1', [handle])).rows[0];
  if (old) {
    await pool.query(`UPDATE products SET name=$2, description=$3, sku=$4, category=$5, price=$6, mrp=$7, stock=$8, status=$9, images=$10 WHERE id=$1`,
      [old.id, data.name, data.description, data.sku, category, price, mrp, data.stock, status, JSON.stringify(images)]);
    updated++;
  } else {
    let h = slug(handle), k = 2; while ((await pool.query('SELECT 1 FROM products WHERE handle=$1', [h])).rows.length) h = slug(handle) + '-' + k++;
    await pool.query(`INSERT INTO products (id, handle, name, description, sku, category, price, mrp, stock, status, is_new, best_seller, trending, aspect, images, created_at, shopify_handle)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,false,0,$12,$13,$14)`,
      ['p' + crypto.randomUUID(), h, data.name, data.description, data.sku, category, price, mrp, data.stock, status, n <= 24, JSON.stringify(images), now - n * 1000, handle]);
    added++;
  }
  if (n % 20 === 0) console.log(`  ${n} products…`);
}
if (!DRY) for (const c of cats) await pool.query('INSERT INTO categories (name, position, created_at) VALUES ($1, (SELECT COALESCE(MAX(position),0)+1 FROM categories), $2) ON CONFLICT (name) DO NOTHING', [c, now]);
if (!DRY) await pool.end();
console.log(`${DRY ? 'Dry run: ' : ''}${n} products read · ${added} added · ${updated} updated · ${skipped} skipped · categories: ${[...cats].join(', ')}`);
