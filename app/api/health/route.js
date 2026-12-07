import { route } from '@/lib/http.js';
export const dynamic = 'force-dynamic';
export const GET = route(() => ({ ok: true, time: new Date().toISOString() }));
