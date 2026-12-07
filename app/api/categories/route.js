import { route } from '@/lib/http.js';
import { categoryNames } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

export const GET = route(async () => ({ categories: await categoryNames() }));
