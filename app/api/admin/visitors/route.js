import { route } from '@/lib/http.js';
import { requirePermission } from '@/lib/store.js';
import { snapshot } from '@/lib/visitors.js';

export const dynamic = 'force-dynamic';

// Live visitors on the store (admin: customers.read).
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'customers.read');
  return snapshot();
});
