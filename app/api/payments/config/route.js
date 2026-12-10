import { route } from '@/lib/http.js';
import { gatewayOn } from '@/lib/payments.js';
import { availableMethods } from '@/lib/settings.js';
export const dynamic = 'force-dynamic';

// Tells the store which payment methods to show (admin's choice, online ones only when the gateway is connected).
export const GET = route(async () => {
  const methods = await availableMethods();
  return { online: gatewayOn() && methods.some(m => m !== 'Cash on delivery'), methods };
});
