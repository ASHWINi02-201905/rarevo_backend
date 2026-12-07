import { route } from '@/lib/http.js';
import { requireUser, userOut } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => ({ user: userOut(await requireUser(req)) }));
