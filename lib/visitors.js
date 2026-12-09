/* Live visitors, kept in memory (fine for one server; the list is only "who is on the store right now").
   A visitor disappears after 60 seconds without a ping. */
const g = globalThis;
const live = (g.__rvLive ||= new Map());
const day = (g.__rvDay ||= { key: '', ids: new Set() });
const MAX = 3000;
const clip = (s, n) => String(s || '').slice(0, n);
const device = ua => (/mobile|android|iphone/i.test(ua) ? 'Mobile' : 'Desktop') + ' · ' +
  (/edg/i.test(ua) ? 'Edge' : /chrome/i.test(ua) ? 'Chrome' : /safari/i.test(ua) ? 'Safari' : /firefox/i.test(ua) ? 'Firefox' : 'Browser');

function sweep() {
  const cut = Date.now() - 60000;
  for (const [id, v] of live) if (v.lastSeen < cut) live.delete(id);
}

export function ping(b, headers) {
  const id = clip(b.vid, 24).replace(/[^\w-]/g, '');
  if (!id) return false;
  const now = Date.now(), k = new Date().toISOString().slice(0, 10);
  if (k !== day.key) { day.key = k; day.ids.clear(); }
  if (live.size >= MAX && !live.has(id)) sweep();
  if (live.size >= MAX && !live.has(id)) return true;   // too many at once: ignore extras, never grow without limit
  if (day.ids.size < 50000) day.ids.add(id);
  const old = live.get(id) || { id, firstSeen: now, views: 0 }, page = clip(b.page, 120);
  live.set(id, {
    ...old, name: clip(b.name, 60) || null, email: clip(b.email, 80) || null, page,
    views: old.views + (page !== old.page ? 1 : 0) || 1,
    device: device(headers.get('user-agent') || ''),
    city: clip(headers.get('x-vercel-ip-city') || headers.get('cf-ipcity') || '', 40), lastSeen: now
  });
  return true;
}

export function snapshot() {
  sweep();
  return { visitors: [...live.values()], today: day.ids.size };
}
