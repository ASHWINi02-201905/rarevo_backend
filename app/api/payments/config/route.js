import { route } from '@/lib/http.js';
import { gatewayOn } from '@/lib/payments.js';
import { PROOF_PAYMENT } from '@/lib/store.js';
export const dynamic = 'force-dynamic';

// Tells the store which payment methods to show.
export const GET = route(async () => {
  const online = gatewayOn();
  return { online, proofMethod: PROOF_PAYMENT, methods: online ? ['UPI', 'Credit / debit card', 'Net banking', 'Cash on delivery', PROOF_PAYMENT] : ['Cash on delivery', PROOF_PAYMENT] };
});
