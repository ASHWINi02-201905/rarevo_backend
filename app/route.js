import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

// Index for "/" so hosts (Render health checks, browsers) get a clear answer instead of 404.
export const GET = () => NextResponse.json({ name: 'RAREVO API', ok: true, health: '/api/health', products: '/api/products' });
