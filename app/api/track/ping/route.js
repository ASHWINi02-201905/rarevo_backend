import { route, readJson, HttpError } from '@/lib/http.js';
import { ping } from '@/lib/visitors.js';

// Public: the store's tracker.js calls this every ~20 seconds. Name/email sent here are unverified.
export const POST = route(async ({ req }) => {
  const b = await readJson(req, 2e3);
  if (!ping(b, req.headers)) throw new HttpError(400, 'Bad request');
  return { ok: 1 };
});
