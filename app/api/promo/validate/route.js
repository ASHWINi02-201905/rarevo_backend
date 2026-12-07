import { route, readJson, HttpError } from '@/lib/http.js';
import cfg from '@/lib/config.js';
import { str } from '@/lib/store.js';

export const POST = route(async ({ req }) => {
  const b = await readJson(req, 10e3), code = str(b.code, 30).toUpperCase();
  if (!cfg.PROMOS[code]) throw new HttpError(400, 'That code isn’t valid');
  return { code, percent: cfg.PROMOS[code] };
});
