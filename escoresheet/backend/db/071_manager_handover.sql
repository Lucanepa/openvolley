-- 071_manager_handover.sql: the one-time sign-in handover from the scorer apps
-- to manager.openvolley.app (lib/auth.js manager-handover, /peek, /exchange).
--
-- Adds one purpose to auth.app_tokens (db/010): manager_profile, a 60-second
-- single-use token. Same table, same rules as the email links: only the
-- SHA-256 is stored, rows go with the account (FK cascade) and are swept by
-- sweepExpiredTokens.
--
-- Run as ov_owner after 070. Idempotent. One transaction. Safe under the
-- running backend: the old purposes stay valid, the constraint only widens.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The session a handover makes is linked to the session that asked for the
-- token: cascaded away with it (sign-out, sign-out everywhere, a password change)
ALTER TABLE auth.app_sessions ADD COLUMN IF NOT EXISTS parent_token_hash bytea
  REFERENCES auth.app_sessions (token_hash) ON DELETE CASCADE;
-- and the token knows that session, so the exchange can link to it
ALTER TABLE auth.app_tokens ADD COLUMN IF NOT EXISTS source_token_hash bytea
  REFERENCES auth.app_sessions (token_hash) ON DELETE CASCADE;
-- the cascades (session deletes, the sweep) find the rows through these
CREATE INDEX IF NOT EXISTS app_sessions_parent_token_idx ON auth.app_sessions (parent_token_hash)
  WHERE parent_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS app_tokens_source_token_idx ON auth.app_tokens (source_token_hash)
  WHERE source_token_hash IS NOT NULL;

ALTER TABLE auth.app_tokens DROP CONSTRAINT IF EXISTS app_tokens_purpose_check;
ALTER TABLE auth.app_tokens
  ADD CONSTRAINT app_tokens_purpose_check
  CHECK (purpose IN ('reset', 'confirm', 'manager_profile'));

COMMIT;
