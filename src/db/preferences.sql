-- R32 (G2): per-account preference memory, additive after schema.sql. Apply separately on an authorized target.
-- One row per account: likes, dislikes and spice level, the order-history opt-in and up to five recent order ids.
-- Never holds restrictions (diet and allergens stay in tg_users.profile). Rows go with the account.
CREATE TABLE IF NOT EXISTS tg_preferences (
  user_id text PRIMARY KEY REFERENCES tg_users(id) ON DELETE CASCADE,
  memory jsonb NOT NULL CHECK (jsonb_typeof(memory) = 'object' AND octet_length(memory::text) <= 8192),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
