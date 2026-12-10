import { route, readJson } from '@/lib/http.js';
import { str, checkPromo } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3);
  return await checkPromo(str(b.code, 30));
});
