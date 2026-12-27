-- R42 (bonus X3): group orders from a shared link. Additive after schema.sql and accounts.sql; apply separately
-- on an authorized target. Until it is applied, /api/group answers 503 and the rest of the app is unaffected.
--
-- A link carries a random 256-bit token in its #fragment; only the token's SHA-256 digest is stored, so a database
-- read cannot rebuild a working link. Friends' dishes go into the host's own cart (tg_carts) through the normal
-- add_to_cart rules; tg_group_items only records who added what, for display and for "remove my item".
CREATE TABLE IF NOT EXISTS tg_groups (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  host_user_id text NOT NULL REFERENCES tg_users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL CHECK (restaurant_id ~ '^R[0-9]{3}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  CHECK (expires_at > created_at)
);
-- At most one open link per host: creating a new one closes the previous one first.
CREATE UNIQUE INDEX IF NOT EXISTS tg_groups_one_open ON tg_groups (host_user_id) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS tg_group_items (
  token_digest text NOT NULL REFERENCES tg_groups(token_digest) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES tg_users(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 30),
  dish_id text NOT NULL CHECK (dish_id ~ '^D[0-9]{4}$'),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  PRIMARY KEY (token_digest, user_id, dish_id)
);

-- R58: who has joined a link (the host too), with the display name they chose, in join order. Additive and idempotent:
-- until it is applied, the app lists only friends who added a dish and joining still works without being recorded.
CREATE TABLE IF NOT EXISTS tg_group_members (
  token_digest text NOT NULL REFERENCES tg_groups(token_digest) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES tg_users(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 30),
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (token_digest, user_id)
);

-- R58: per-link state. baseline: the host's cart when the link was made (dish id → portions), so cancelling the group
-- removes only what was added since. cancelled_at: the host ended the group early (tg_groups.closed_at is set too).
CREATE TABLE IF NOT EXISTS tg_group_state (
  token_digest text PRIMARY KEY REFERENCES tg_groups(token_digest) ON DELETE CASCADE,
  baseline jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(baseline) = 'object'),
  cancelled_at timestamptz
);
