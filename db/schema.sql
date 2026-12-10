-- RAREVO database schema (PostgreSQL / Neon). Safe to run more than once.

CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  handle      TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sku         TEXT NOT NULL DEFAULT '',
  category    TEXT NOT NULL,
  price       INTEGER NOT NULL CHECK (price > 0),
  mrp         INTEGER NOT NULL DEFAULT 0,
  stock       INTEGER CHECK (stock IS NULL OR stock >= 0),  -- NULL = unlimited
  status      TEXT NOT NULL DEFAULT 'published',
  is_new      BOOLEAN NOT NULL DEFAULT TRUE,
  aspect      DOUBLE PRECISION NOT NULL DEFAULT 0,
  images      JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS products_status_created_idx ON products (status, created_at DESC);

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE,
  password    TEXT NOT NULL,
  created_at  BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL UNIQUE,
  password     TEXT NOT NULL,
  must_change  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  admin_id    TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at  BIGINT NOT NULL,
  exp         BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_admin_idx ON sessions (admin_id);

CREATE TABLE IF NOT EXISTS resets (
  hash        TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  account_id  TEXT NOT NULL,
  exp         BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  user_id         TEXT,
  customer_name   TEXT NOT NULL DEFAULT '',
  customer_email  TEXT NOT NULL DEFAULT '',
  shipping        JSONB NOT NULL DEFAULT '{}'::jsonb,
  payment         TEXT NOT NULL DEFAULT '',
  items           JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal        INTEGER NOT NULL DEFAULT 0,
  discount        INTEGER NOT NULL DEFAULT 0,
  shipping_fee    INTEGER NOT NULL DEFAULT 0,
  total           INTEGER NOT NULL DEFAULT 0,
  promo           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'placed',
  created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders (created_at DESC);

-- Payments (safe to re-run)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status     TEXT   NOT NULL DEFAULT 'pending';  -- pending | paid | cod | failed | refunded | refund_due
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_provider   TEXT   NOT NULL DEFAULT '';         -- razorpay | cod | manual
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gateway_order_id   TEXT   NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT   NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at            BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source             TEXT   NOT NULL DEFAULT 'store';    -- store | admin
CREATE INDEX IF NOT EXISTS orders_gateway_idx ON orders (gateway_order_id);

-- Best seller / trending flags (set from the admin panel)
ALTER TABLE products ADD COLUMN IF NOT EXISTS best_seller BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS trending    BOOLEAN NOT NULL DEFAULT FALSE;

-- One-time: the old fixed "Tops" category was merged into Dresses (runs only before the categories table exists)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'categories') THEN
    UPDATE products SET category = 'Dresses' WHERE category = 'Tops';
  END IF;
END $$;

-- Categories are managed from the admin panel
CREATE TABLE IF NOT EXISTS categories (
  name        TEXT PRIMARY KEY,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  BIGINT NOT NULL DEFAULT 0
);
INSERT INTO categories (name, position, created_at) VALUES ('Handbags', 1, 0), ('Dresses', 2, 0) ON CONFLICT DO NOTHING;
-- keep any category already used by a product
INSERT INTO categories (name, position, created_at)
  SELECT DISTINCT category, 99, 0 FROM products ON CONFLICT DO NOTHING;

-- ============================================================
-- Admin roles (safe to re-run)
-- Roles: owner | admin | order_manager | product_manager
-- Existing admins become 'owner' the first time this runs (they have full access today).
-- ============================================================
ALTER TABLE admins ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner'
  CHECK (role IN ('owner', 'admin', 'order_manager', 'product_manager'));
-- After that one-time backfill, any admin row created without an explicit role gets the normal 'admin' role, not 'owner'.
ALTER TABLE admins ALTER COLUMN role SET DEFAULT 'admin';
ALTER TABLE admins ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

-- Record of admin-management actions (who created / changed / disabled whom). No foreign keys, so history survives deletions.
CREATE TABLE IF NOT EXISTS admin_audit (
  id           BIGSERIAL PRIMARY KEY,
  actor_id     TEXT NOT NULL,
  actor_email  TEXT NOT NULL DEFAULT '',
  action       TEXT NOT NULL,
  target_id    TEXT NOT NULL DEFAULT '',
  target_email TEXT NOT NULL DEFAULT '',
  detail       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit (created_at DESC);

-- Customer account: profile details, saved addresses and order tracking (safe to re-run)
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone     TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS alt_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS gender    TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS birthday  TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS location  TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS addresses (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  line        TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  state       TEXT NOT NULL DEFAULT '',
  pin         TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'Home',
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS addresses_user_idx ON addresses (user_id, created_at);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier      TEXT  NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_id  TEXT  NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_url TEXT  NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status_log   JSONB NOT NULL DEFAULT '[]'::jsonb;  -- [{ "status": "shipped", "at": 1700000000000 }]

-- ============================================================
-- Order notifications + negotiated (WhatsApp / phone) orders (safe to re-run)
-- ============================================================
-- Orders that existed before notifications were added are marked as already notified, so they never trigger a message.
-- Runs once only: it is skipped when the column already exists.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'notified_at') THEN
    ALTER TABLE orders ADD COLUMN notified_at BIGINT;
    UPDATE orders SET notified_at = created_at;
  END IF;
END $$;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel              TEXT    NOT NULL DEFAULT '';   -- whatsapp | phone | walkin (admin-placed orders)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS list_total           INTEGER;                       -- total at list price, before any negotiation
ALTER TABLE orders ADD COLUMN IF NOT EXISTS negotiation_discount INTEGER NOT NULL DEFAULT 0;    -- rupees given off through negotiation
ALTER TABLE orders ADD COLUMN IF NOT EXISTS negotiation_note     TEXT    NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS negotiated_by        TEXT    NOT NULL DEFAULT '';   -- admin email who agreed the price

-- Browsers that subscribed to push notifications in the admin panel
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  admin_id    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_admin_idx ON push_subscriptions (admin_id);

-- Payment proof (screenshot / receipt) uploaded at checkout for the manual "upload proof" payment method
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof TEXT NOT NULL DEFAULT '';

-- ============================================================
-- Discount codes managed from the admin panel (safe to re-run)
-- ============================================================
-- Created once. The existing RAREVO10 code is copied in so customers lose nothing; after that, codes live in the admin panel.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'promo_codes') THEN
    CREATE TABLE promo_codes (
      code        TEXT PRIMARY KEY,                                  -- upper-case, e.g. FESTIVE15
      percent     INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 90), -- percentage off the item subtotal
      description TEXT    NOT NULL DEFAULT '',
      active      BOOLEAN NOT NULL DEFAULT TRUE,
      min_order   INTEGER NOT NULL DEFAULT 0,                        -- minimum item subtotal in rupees (0 = none)
      max_uses    INTEGER,                                           -- NULL = unlimited
      used_count  INTEGER NOT NULL DEFAULT 0,
      starts_at   BIGINT,                                            -- ms since epoch, NULL = already started
      expires_at  BIGINT,                                            -- ms since epoch, NULL = never expires
      created_by  TEXT    NOT NULL DEFAULT '',
      created_at  BIGINT  NOT NULL
    );
    INSERT INTO promo_codes (code, percent, description, created_by, created_at)
    VALUES ('RAREVO10', 10, 'Original store code', 'system', (extract(epoch FROM now()) * 1000)::bigint);
  END IF;
END $$;
