-- S1 only. Run in a dedicated database, in the same transaction as the checked import.
CREATE TABLE IF NOT EXISTS tg_restaurants (
  id text PRIMARY KEY,
  data jsonb NOT NULL CHECK ((data->>'id') IS NOT DISTINCT FROM id)
);
CREATE TABLE IF NOT EXISTS tg_dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES tg_restaurants(id),
  data jsonb NOT NULL CHECK ((data->>'id') IS NOT DISTINCT FROM id
                         AND (data->>'restaurant_id') IS NOT DISTINCT FROM restaurant_id)
);
CREATE INDEX IF NOT EXISTS tg_dishes_menu ON tg_dishes(restaurant_id, id);

CREATE TABLE IF NOT EXISTS tg_users (
  id text PRIMARY KEY,
  profile jsonb NOT NULL CHECK (
    (profile->>'userId') IS NOT DISTINCT FROM id
    AND (jsonb_typeof(profile->'allergens') = 'array'
      AND jsonb_typeof(profile->'unrecognizedAllergens') = 'array'
      AND profile->>'diet' IN ('veg','nonveg','jain','eggetarian')
      AND (profile->>'profileVersion')::integer > 0
      AND (profile->>'budget')::bigint BETWEEN 0 AND 9007199254740991
      AND profile ? 'address' AND profile ? 'city') IS TRUE
  )
);
CREATE TABLE IF NOT EXISTS tg_sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  user_id text NOT NULL REFERENCES tg_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS tg_sessions_owner ON tg_sessions(user_id);
CREATE TABLE IF NOT EXISTS tg_carts (
  user_id text PRIMARY KEY REFERENCES tg_users(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0)
);
CREATE TABLE IF NOT EXISTS tg_lines (
  user_id text NOT NULL REFERENCES tg_carts(user_id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES tg_dishes(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id)
);
