import { route } from '@/lib/http.js';
import { requireAnyAdmin, adminOut } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

export const GET = route(async ({ req }) => ({
  admin: adminOut(await requireAnyAdmin(req, true))
}));
