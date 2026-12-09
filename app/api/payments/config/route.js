import { route } from '@/lib/http.js';
import { gatewayOn } from '@/lib/payments.js';
export const dynamic = 'force-dynamic';

// Tells the store which payment methods to show.
export const GET = route(async () => {
  const online = gatewayOn();
  return { online, methods: online ? ['UPI', 'Credit / debit card', 'Net banking', 'Cash on delivery'] : ['Cash on delivery'] };
});
