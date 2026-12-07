
import crypto from 'node:crypto';
import cfg from './config.js';

const b64 = b => Buffer.from(b).toString('base64url');

const sign = s =>
  crypto.createHmac('sha256', cfg.SECRET)
    .update(s)
    .digest('base64url');

export function makeToken(payload, ttlSec) {
  const body = b64(
    JSON.stringify({
      ...payload,
      exp: Math.floor(Date.now() / 1000) + ttlSec
    })
  );

  return body + '.' + sign(body);
}

export function readToken(tok) {
  if (!tok || typeof tok !== 'string') return null;

  const [body, sig] = tok.split('.');

  if (!body || !sig) return null;

  const good = sign(body);

  if (
    sig.length !== good.length ||
    !crypto.timingSafeEqual(
      Buffer.from(sig),
      Buffer.from(good)
    )
  ) {
    return null;
  }

  try {
    const p = JSON.parse(
      Buffer.from(body, 'base64url').toString()
    );

    return p.exp > Date.now() / 1000 ? p : null;
  } catch (e) {
    return null;
  }
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');

  return (
    salt +
    ':' +
    crypto.scryptSync(pw, salt, 64).toString('hex')
  );
}

export function checkPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');

  if (!salt || !hash) return false;

  const h = crypto.scryptSync(pw, salt, 64);
  const g = Buffer.from(hash, 'hex');

  return (
    g.length === h.length &&
    crypto.timingSafeEqual(g, h)
  );
}

// req is a standard Web Request
export function fromRequest(req) {
  const h = req.headers.get('authorization') || '';

  return readToken(
    h.startsWith('Bearer ') ? h.slice(7) : ''
  );
}
