-- S2 checkout tables (Claude-owned migration, contract s2-draft-2). Applies AFTER src/db/schema.sql (S1, Codex).
-- Additive only: no S1 table is altered. Not yet applied to any shared database; tests use disposable schemas.
-- Integrity enforced in storage as well as the domain (CX-06 C6):
--   owner/confirmation links via composite FKs, one order per confirmation (UNIQUE), unique opaque IDs.
CREATE TABLE IF NOT EXISTS tg_confirmations (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  user_id text NOT NULL REFERENCES tg_users(id) ON DELETE CASCADE,
  cart_version integer NOT NULL CHECK (cart_version >= 0),
  profile_version integer NOT NULL CHECK (profile_version > 0),
  restaurant_id text NOT NULL REFERENCES tg_restaurants(id),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0),
  total integer NOT NULL CHECK (total >= 0),
  max_total bigint CHECK (max_total >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  used_at timestamptz,
  UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS tg_confirmations_owner ON tg_confirmations(user_id);

CREATE TABLE IF NOT EXISTS tg_challenges (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  confirmation_id text NOT NULL,
  user_id text NOT NULL,
  reasons jsonb NOT NULL CHECK (jsonb_typeof(reasons) = 'array' AND jsonb_array_length(reasons) > 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  used_at timestamptz,
  FOREIGN KEY (confirmation_id, user_id) REFERENCES tg_confirmations(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS tg_challenges_open ON tg_challenges(confirmation_id, created_at DESC) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS tg_orders (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  user_id text NOT NULL,
  confirmation_id text NOT NULL UNIQUE,
  restaurant_id text NOT NULL REFERENCES tg_restaurants(id),
  restaurant_name text NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
  total integer NOT NULL CHECK (total >= 0),
  delivery jsonb NOT NULL CHECK (jsonb_typeof(delivery) = 'object'),
  prep_minutes integer NOT NULL CHECK (prep_minutes >= 0),
  travel_minutes integer NOT NULL CHECK (travel_minutes >= 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes = prep_minutes + travel_minutes),
  placed_at timestamptz NOT NULL,
  cancelled_at timestamptz CHECK (cancelled_at IS NULL OR cancelled_at >= placed_at),
  FOREIGN KEY (confirmation_id, user_id) REFERENCES tg_confirmations(id, user_id)
);
CREATE INDEX IF NOT EXISTS tg_orders_owner ON tg_orders(user_id);
