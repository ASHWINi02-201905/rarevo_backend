import fs from 'node:fs';
import path from 'node:path';
import cfg from '@/lib/config.js';
export const dynamic = 'force-dynamic';

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#f3efe9"/><text x="200" y="210" font-family="sans-serif" font-size="22" fill="#b8a99c" text-anchor="middle">RAREVO</text></svg>';

export async function GET(req, { params }) {
  const { path: parts } = await params;
  let rel;
  try { rel = parts.map(decodeURIComponent).join('/'); } catch (e) { rel = ''; }
  const file = path.normalize(path.join(cfg.UPLOAD_DIR, rel));
  // refuse ../ escapes
  if (file.startsWith(cfg.UPLOAD_DIR + path.sep) && MIME[path.extname(file).toLowerCase()] && fs.existsSync(file) && fs.statSync(file).isFile()) {
    return new Response(fs.readFileSync(file), { headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()], 'Cache-Control': 'public, max-age=86400' } });
  }
  return new Response(PLACEHOLDER, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' } });
}
