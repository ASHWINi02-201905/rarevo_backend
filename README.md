# RAREVO Backend (API)

Next.js API + Neon PostgreSQL. Runs on **http://localhost:4000**. The store and admin panel live in the separate `rarevo-frontend` folder.

## Setup

1. Install Node.js 18.18 or newer.
2. `npm install`
3. Copy `.env.example` to `.env.local` and fill in `DATABASE_URL` (your Neon string), `JWT_SECRET` and the admin email/password.
4. `npm run db:init` creates the tables (safe to repeat).
5. `npm run admin:create` creates the first admin (an Owner) from `.env.local`. Then add products from the admin panel.
6. `npm run dev`, then open http://localhost:4000/api/health — it should return `{"ok":true,...}`.

For production: `npm run build` then `npm start`. Set `CORS_ORIGINS`, `PUBLIC_URL` and `ADMIN_URL` to your real site addresses.

## Useful commands

| Command | What it does |
| --- | --- |
| `npm run db:init` | Create/update tables |
| `npm run admin:create` | Create the first Owner (does nothing if any admin exists) |
| `node scripts/reset-admin.js email newPassword` | Change the email and password of the oldest active Owner |
| `node scripts/set-admin-email.js email` | Change the email of the oldest active Owner |
| `node scripts/check-admin.js [email] [password]` | List admins and roles; check the oldest active Owner's email and password |
| `npm run test-mail -- you@gmail.com` | Test SMTP settings |

Product photos: the `uploads/products/` folder is empty on purpose. Products that point to a missing photo show a grey RAREVO placeholder. On Render Free, uploaded files are stored on the temporary instance filesystem and can disappear when the service restarts, redeploys, or sleeps. Use this only for short-lived testing. For durable images, move uploads to object storage (for example Cloudinary or an S3-compatible bucket) and store the resulting URLs in Neon. Render Free does not include a persistent disk.

## Payments and stock (Razorpay)
1. Run `npm run db:init` again (adds payment columns; safe to re-run).
2. In `.env.local` set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. Without keys the store offers Cash on delivery only.
3. Razorpay Dashboard > Webhooks: URL `https://YOUR-BACKEND/api/payments/webhook`, events `payment.captured` and `order.paid`.
- Online order flow: `POST /api/orders` holds stock and returns Razorpay details, the store opens Razorpay Checkout, then `POST /api/payments/verify` confirms the signature. Closing the window calls `/api/payments/cancel` and unpaid holds expire after `PAYMENT_HOLD_MIN` minutes, which returns the stock.
- Stock: set a product's stock to 5 in admin. After 5 are sold it becomes Out of stock and checkout is blocked. Blank stock means unlimited.
- Admin cart: `POST /api/admin/orders` places walk-in / phone orders and reduces stock.

## Payment proof (upload a screenshot / receipt)
- The store's **cart** (cart page, side cart and checkout) has a **Payment proof** card. The customer uploads a screenshot or photo of the payment receipt, and **Checkout / Place order stay disabled until an image is added**. The backend enforces this too: `POST /api/orders` is refused without a valid image, whatever the payment method.
- Run `npm run db:init` once (it also runs on every Render start): it adds `orders.payment_proof`. The image is stored in Neon (shrunk in the browser to roughly 100-400 KB), so it survives Render restarts.
- In the admin panel open Orders and press **View payment proof**, check the amount and reference, then set Payment to **Paid**.
- `GET /api/admin/orders/:id/proof` returns the image to staff with the `orders.read` permission only. Order lists only carry a `hasProof` flag, never the image.
- Optional: set `window.RV_PAY_INFO` in the store's `config.js` (your UPI ID / bank details) to show it above the upload box.

## Deploy checklist (Render + Neon)
1. Backend: push the contents of this folder to the GitHub repository root, then create a Render Web Service from `render.yaml`. Set `DATABASE_URL` to your existing Neon connection string, and provide a strong `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
2. The start command runs the idempotent database initialization and first-admin creation before starting Next.js. The first admin is created only if no admin exists.
3. Store and admin: edit `js/config.js` (store) and `config.js` (admin) so `RV_API` is your backend URL, then deploy each as a Render Static Site.
4. Set `CORS_ORIGINS` on the backend to the store and admin URLs.
5. Razorpay: add keys and the webhook (see above). Use test keys first.
6. Photos: Render Free has no persistent disk. Uploaded photos are temporary until object storage is integrated.

## Categories
Managed in the admin panel: Products > Categories (add / delete empty ones), or "+ New category" inside the Add product form. Run `npm run db:init` once after updating so the categories table exists.

## Admin roles

| Role (API value) | Can do |
| --- | --- |
| Owner (`owner`) | Everything, including managing admins and reading the audit log |
| Admin (`admin`) | Products, categories, uploads, orders, customers, stats |
| Order Manager (`order_manager`) | View and manage orders; view products (read-only) |
| Product Manager (`product_manager`) | Products, categories, uploads |

`lib/permissions.js` defines access. The backend enforces it even though the admin panel does not yet hide menus by role.

`npm run admin:create` creates an Owner only when no admin exists. It never promotes or edits an account.

### Managing admins (Owner only)

Send `Authorization: Bearer <token>` from `POST /api/admin/login`.

| Request | Body or query |
| --- | --- |
| `GET /api/admin/admins` | |
| `POST /api/admin/admins` | `{ "name", "email", "role", "password" }` |
| `PATCH /api/admin/admins/<id>` | Any of `{ "name", "role", "active" }` |
| `POST /api/admin/admins/<id>/password` | `{ "password" }` |
| `GET /api/admin/audit` | `limit` (default 50, maximum 200), `before` (the previous `nextBefore`), `action`, `target` |

Audit actions: `admin.create`, `admin.role_change`, `admin.disable`, `admin.enable`, `admin.rename`, `admin.password_reset`.

The password you set for a new admin, or on reset, is temporary (8 to 200 characters). Pass it to them yourself: no email is sent. They must change it at first sign-in (`POST /api/admin/password` with `{ "current", "password" }`). Passwords are never returned, logged or written to the audit log.

### Protections

- You cannot change your own role, disable yourself, or reset your own password through these routes.
- At least one active Owner must always remain.
- A role change, disable or password reset signs that admin out immediately.
- There is no delete route. Disable accounts instead.

### Owner scripts

`reset-admin.js`, `set-admin-email.js` and `check-admin.js` use only the oldest active Owner. They never fall back to another role and never change a role or active status. With no active Owner they stop with an error; recovery is a manual fix by the database owner.

`reset-admin.js` and `set-admin-email.js` do not delete pending password-reset links, so a link already sent stays usable until it expires (30 minutes). `set-admin-email.js` also leaves existing sessions signed in.

## Offline tests

No database or server needed:

```bash
node scripts/test-permissions.js
node scripts/check-routes.js
node scripts/test-admin-auth.js
node scripts/test-admin-management.js
node scripts/test-admin-changes.js
node scripts/test-admin-audit.js
```

## Test Neon (live role test)

**`scripts/test-roles.js` writes to a database. It cannot tell whether that database is a test one, or ask the server which database it uses. You must confirm this yourself.**

Before any step, open the Neon console and note the host and database name of both your **test** and **production** databases.

How the script protects you:

- It accepts only a `localhost` or `127.0.0.1` server and refuses redirects.
- It refuses to run if `DATABASE_URL` is set in the shell, or if `.env.development.local` or `.env.development` exists.
- It refuses the host you give as production, and requires you to type the test `host/dbname`.
- After signing in, it looks for that session in the `.env.local` database and stops if it is missing. This proves only that both use the same database. The sign-in has already written to the server's database, so use an Owner password that exists only in test.

Steps (bash; on Windows use Git Bash):

```bash
npm ci
npm run build
# Now point DATABASE_URL in .env.local at the TEST database.
unset DATABASE_URL
export ROLES_TEST_CONFIRM='<test-host>/<dbname>'
export ROLES_TEST_PROD_HOST='<production-host>'
node scripts/test-roles.js --check-target   # connects to nothing; STOP if it fails

# These write to the test database
npm run db:init
npm run db:init
npm run admin:create
```

Start the server in a second terminal, in the same folder, with `DATABASE_URL` unset: `npm run dev`. Restart it if it was already running. Then, in the first terminal:

```bash
read -r  -p 'Test Owner email: ' ROLES_TEST_EMAIL
read -rs -p 'Test Owner password: ' ROLES_TEST_PASSWORD
export ROLES_TEST_EMAIL ROLES_TEST_PASSWORD
node scripts/test-roles.js http://localhost:4000
unset ROLES_TEST_EMAIL ROLES_TEST_PASSWORD
```

What stays behind in test: four disabled `roles-test-...@example.invalid` admins per run, their audit rows and some sessions. Listing orders can also expire old unpaid orders and restore their stock. If you interrupt the script, disable any temporary admins that are still active. Admin creation is limited to 10 per 10 minutes per Owner, so after repeated runs wait or restart the server.

## New-order alerts (WhatsApp + admin push)

Every **website** order (Cash on delivery when placed, online orders once payment is confirmed) sends:

1. a WhatsApp message to the RAREVO number(s) in `WHATSAPP_TO`, and
2. a push notification to every admin browser that pressed **🔔 Enable alerts** in the admin panel.

Each order is announced once (`orders.notified_at`). A failed alert never blocks or fails the order. Orders placed from the admin cart do not trigger alerts.

**WhatsApp (Meta WhatsApp Business Cloud API)** — set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TO` (e.g. `919876543210`, comma separated for several). WhatsApp only lets a business message someone first with an approved *template*, so create one (category Utility) with 7 body variables and set `WHATSAPP_TEMPLATE`:

`New order {{1}} from {{2}} ({{3}}). Items: {{4}}. Total {{5}}, {{6}}. Deliver to: {{7}}`

Without a template a plain text message is sent, which WhatsApp delivers only if the receiving number messaged the API number in the last 24 hours. The receiving number must be different from the API sender number.

**Admin push** — run `npx web-push generate-vapid-keys` once and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (and optionally `VAPID_SUBJECT`). On iPhone, the admin panel must be added to the Home Screen first. Without keys, the panel still checks for new orders every 30 seconds while it is open.

Run `npm run db:init` after deploying (it runs automatically in `render.yaml`'s start command).

## Negotiated orders (admin cart: WhatsApp / phone / walk-in)

`POST /api/admin/orders` accepts, besides the existing fields:

| Field | Meaning |
| --- | --- |
| `channel` | `whatsapp`, `phone` or `walkin` |
| `items[].negotiatedPrice` | Agreed unit price, 0 up to the list price |
| `negotiation.extraDiscount` | Flat rupees off the whole order |
| `negotiation.note` | Why (max 300 characters) |

The server recomputes every total and rejects a price above list price or a discount above the order value. The order stores the list-price total (`list_total`), the saving (`negotiation_discount`), the note and the admin who agreed it (`negotiated_by`). A promo code is not combined with a negotiated price.

## Discount codes
Codes are managed in the admin panel (Discounts page): add, pause, edit, set a minimum order, a usage limit and start/expiry dates. They are stored in the `promo_codes` table, created by `npm run db:init` (the old `RAREVO10` code is copied in). Until `db:init` has run, `RAREVO10` keeps working from `lib/config.js`.
Endpoints: `GET/POST /api/admin/promos`, `PATCH/DELETE /api/admin/promos/[code]` (Owner and Admin roles). Offline test: `node scripts/test-promos.js`.
