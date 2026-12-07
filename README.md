# RAREVO Backend (API)

Next.js API + Neon PostgreSQL. Runs on **http://localhost:4000**. The store and admin panel live in the separate `rarevo-frontend` folder.

## Setup

1. Install Node.js 18.18 or newer.
2. `npm install`
3. Copy `.env.example` to `.env.local` and fill in `DATABASE_URL` (your Neon string), `JWT_SECRET` and the admin email/password.
4. `npm run db:init` creates the tables (safe to repeat).
5. `npm run admin:create` creates the admin from `.env.local`. Then add products from the admin panel.
6. `npm run dev`, then open http://localhost:4000/api/health — it should return `{"ok":true,...}`.

For production: `npm run build` then `npm start`. Set `CORS_ORIGINS`, `PUBLIC_URL` and `ADMIN_URL` to your real site addresses.

## Useful commands

| Command | What it does |
| --- | --- |
| `npm run db:init` | Create/update tables |
| `npm run admin:create` | Create the first admin |
| `node scripts/reset-admin.js email newPassword` | Change admin email and password |
| `node scripts/check-admin.js email password` | Test an admin login |
| `npm run test-mail -- you@gmail.com` | Test SMTP settings |

Product photos: the `uploads/products/` folder is empty on purpose. Products that point to a missing photo show a grey RAREVO placeholder. On Render Free, uploaded files are stored on the temporary instance filesystem and can disappear when the service restarts, redeploys, or sleeps. Use this only for short-lived testing. For durable images, move uploads to object storage (for example Cloudinary or an S3-compatible bucket) and store the resulting URLs in Neon. Render Free does not include a persistent disk.

## Payments and stock (Razorpay)
1. Run `npm run db:init` again (adds payment columns; safe to re-run).
2. In `.env.local` set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. Without keys the store offers Cash on delivery only.
3. Razorpay Dashboard > Webhooks: URL `https://YOUR-BACKEND/api/payments/webhook`, events `payment.captured` and `order.paid`.
- Online order flow: `POST /api/orders` holds stock and returns Razorpay details, the store opens Razorpay Checkout, then `POST /api/payments/verify` confirms the signature. Closing the window calls `/api/payments/cancel` and unpaid holds expire after `PAYMENT_HOLD_MIN` minutes, which returns the stock.
- Stock: set a product's stock to 5 in admin. After 5 are sold it becomes Out of stock and checkout is blocked. Blank stock means unlimited.
- Admin cart: `POST /api/admin/orders` places walk-in / phone orders and reduces stock.

## Deploy checklist (Render + Neon)
1. Backend: push the contents of this folder to the GitHub repository root, then create a Render Web Service from `render.yaml`. Set `DATABASE_URL` to your existing Neon connection string, and provide a strong `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
2. The start command runs the idempotent database initialization and first-admin creation before starting Next.js. The first admin is created only if no admin exists.
3. Store and admin: edit `js/config.js` (store) and `config.js` (admin) so `RV_API` is your backend URL, then deploy each as a Render Static Site.
4. Set `CORS_ORIGINS` on the backend to the store and admin URLs.
5. Razorpay: add keys and the webhook (see above). Use test keys first.
6. Photos: Render Free has no persistent disk. Uploaded photos are temporary until object storage is integrated.

## Categories
Managed in the admin panel: Products > Categories (add / delete empty ones), or "+ New category" inside the Add product form. Run `npm run db:init` once after updating so the categories table exists.
