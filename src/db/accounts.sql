-- S3, additive after schema.sql. Apply separately only on an authorized target.
CREATE TABLE IF NOT EXISTS tg_web_accounts (
  user_id text PRIMARY KEY REFERENCES tg_users(id) ON DELETE CASCADE,
  username text NOT NULL CONSTRAINT tg_web_username UNIQUE
    CHECK (username ~ '^[a-z0-9_]{3,32}$'),
  salt bytea NOT NULL CHECK (octet_length(salt) = 16),
  -- v1 uses scrypt N=32768, r=8, p=3 and a 32-byte result.
  verifier bytea NOT NULL CHECK (octet_length(verifier) = 32)
);
