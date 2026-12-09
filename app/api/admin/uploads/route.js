import { route, readJson } from '@/lib/http.js';
import { requirePermission, saveDataUrl } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  await requirePermission(req, 'uploads.write');
  const b = await readJson(req, 12e6);
  const file = saveDataUrl(b.data);
  return { file, path: '/uploads/products/' + file };
});
