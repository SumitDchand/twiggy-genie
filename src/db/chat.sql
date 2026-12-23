-- Genie chat-session memory, additive after schema.sql (and accounts.sql). Apply separately on an authorized target.
-- One row per signed-in web session (session_digest = tg_sessions.digest, the SHA-256 of the cookie bearer).
-- Writes are compare-and-set on version; busy_until_ms is a turn lease. Times are app-clock epoch milliseconds.
-- A pending order approval is never stored while a turn runs (src/agent/chat.ts burns it at claim time).
CREATE TABLE IF NOT EXISTS tg_chat_sessions (
  session_digest text PRIMARY KEY REFERENCES tg_sessions(digest) ON DELETE CASCADE,
  version bigint NOT NULL CHECK (version > 0),
  cursor text NOT NULL CHECK (cursor ~ '^[0-9a-f-]{0,64}$'),
  profile_version integer NOT NULL CHECK (profile_version > 0),
  expires_ms bigint NOT NULL,
  busy_until_ms bigint,
  state jsonb NOT NULL CHECK (octet_length(state::text) <= 262144),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS tg_chat_sessions_expiry ON tg_chat_sessions(expires_ms);
