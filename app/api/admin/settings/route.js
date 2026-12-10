import { route, readJson, HttpError } from '@/lib/http.js';
import { requirePermission, PAYMENTS } from '@/lib/store.js';
import { gatewayOn, keyId } from '@/lib/payments.js';
import { paymentSettings, setSetting, availableMethods } from '@/lib/settings.js';
export const dynamic = 'force-dynamic';

const view = async () => {
  const k = keyId();
  return {
    payments: {
      all: PAYMENTS,
      enabled: (await paymentSettings()).enabled,
      showing: await availableMethods(),
      gateway: { provider: 'Razorpay', connected: gatewayOn(), mode: !k ? null : k.startsWith('rzp_live_') ? 'live' : 'test', keyHint: k ? k.slice(0, 9) + '…' + k.slice(-4) : null }
    }
  };
};

// Store settings: payment methods shown at checkout and gateway status.
export const GET = route(async ({ req }) => {
  await requirePermission(req, 'settings.manage');
  return view();
});

export const PUT = route(async ({ req }) => {
  await requirePermission(req, 'settings.manage');
  const b = await readJson(req);
  const en = b && b.payments && b.payments.enabled;
  if (!Array.isArray(en)) throw new HttpError(400, 'Send payments.enabled as a list');
  const clean = PAYMENTS.filter(m => en.includes(m));
  if (!clean.length) throw new HttpError(400, 'Keep at least one payment method switched on');
  await setSetting('payments', { enabled: clean });
  return view();
});
