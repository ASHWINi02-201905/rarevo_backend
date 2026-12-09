# RAREVO backend: setup on Render + Neon

## 1. Environment variables (Render > your service > Environment)
| Name | Value |
|---|---|
| DATABASE_URL | your Neon connection string (rotate the password if it was ever shared) |
| JWT_SECRET | created automatically by render.yaml (or any long random text) |
| ADMIN_EMAIL | email of the first Owner |
| ADMIN_PASSWORD | strong password for the first Owner (not Rarevo@2026) |
| CORS_ORIGINS | https://rarevo-frontend.pages.dev,https://rarevo-admin.pages.dev |
| PUBLIC_URL | https://rarevo-frontend.pages.dev |
| ADMIN_URL | https://rarevo-admin.pages.dev |
| RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET | from Razorpay (without them only Cash on delivery shows) |
| RAZORPAY_WEBHOOK_SECRET | the secret you set for the webhook |

## 2. Database
On every start Render runs `npm run db:init` (creates all tables, safe to repeat) and `npm run admin:create` (creates the first Owner only if no admin exists).
Nothing needs to be typed in Neon by hand.

## 3. More admins
Sign in to the admin panel as the Owner, open **Admins**, and add people. They set their own password at first sign-in.

## 4. Razorpay webhook
Dashboard > Webhooks > URL `https://rarevo-backend.onrender.com/api/payments/webhook`, events `payment.captured` and `order.paid`, and use the same secret as RAZORPAY_WEBHOOK_SECRET.
This confirms an order even if the customer closes the browser after paying.

## 5. Add products
Admin panel > Products > Add product. The store shows nothing until products exist.
