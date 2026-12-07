import { NextResponse } from 'next/server';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// Wrap a route handler: returns JSON, turns HttpError into { error } with the right status.
export const route = handler => async (req, ctx) => {
  try {
    const params = ctx && ctx.params ? await ctx.params : {};
    const out = await handler({ req, params, ip: clientIp(req) });
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(e);
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
  }
};

export async function readJson(req, limit) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > limit) throw new HttpError(413, 'Request too large');
  const text = await req.text();
  if (text.length > limit) throw new HttpError(413, 'Request too large');
  if (!text) return {};
  try { return JSON.parse(text); } catch (e) { throw new HttpError(400, 'Invalid JSON'); }
}

// Behind a proxy / Vercel / nginx the real address arrives in x-forwarded-for.
export function clientIp(req) {
  const xf = req.headers.get('x-forwarded-for');
  return (xf ? xf.split(',')[0].trim() : req.headers.get('x-real-ip')) || 'local';
}
