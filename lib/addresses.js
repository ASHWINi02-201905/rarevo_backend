import { HttpError } from './http.js';
import { str } from './store.js';

export const ADDRESS_COLS = `id, name, phone, line, city, state, pin, kind, is_default AS "isDefault", created_at AS "createdAt"`;
export const MAX_ADDRESSES = 10;
const KINDS = ['Home', 'Work', 'Other'];

export const addressOut = a => ({ ...a, createdAt: Number(a.createdAt) });

// Validate the fields sent by the browser. Returns clean values or throws a 400 with a clear message.
export function cleanAddress(b) {
  const a = {
    name: str(b.name, 80),
    phone: str(b.phone, 15).replace(/[\s-]/g, ''),
    line: str(b.line, 200),
    city: str(b.city, 80),
    state: str(b.state, 60),
    pin: str(b.pin, 6),
    kind: KINDS.includes(b.kind) ? b.kind : 'Home'
  };
  if (!a.name) throw new HttpError(400, 'Enter the name for this address');
  if (!/^[6-9][0-9]{9}$/.test(a.phone)) throw new HttpError(400, 'Enter a valid 10-digit mobile number');
  if (a.line.length < 5) throw new HttpError(400, 'Enter the full address (house, street, area)');
  if (!a.city) throw new HttpError(400, 'Enter the city');
  if (!/^[0-9]{6}$/.test(a.pin)) throw new HttpError(400, 'Enter a valid 6-digit PIN code');
  return a;
}
