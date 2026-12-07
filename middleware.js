import { NextResponse } from 'next/server';

// CORS for /api/*: the store and admin are separate sites, so the browser needs permission to call this API.
export const config = { matcher: ['/api/:path*'] };

export function middleware(req) {
  const allowed = (process.env.CORS_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);
  const origin = req.headers.get('origin');
  const res = req.method === 'OPTIONS' ? new NextResponse(null, { status: 204 }) : NextResponse.next();
  if (origin) {
    if (allowed.includes('*')) res.headers.set('Access-Control-Allow-Origin', '*');
    else if (allowed.includes(origin)) { res.headers.set('Access-Control-Allow-Origin', origin); res.headers.set('Vary', 'Origin'); }
    res.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.headers.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
  return res;
}
