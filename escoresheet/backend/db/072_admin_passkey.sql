-- 072_admin_passkey.sql: admin rights need a passkey (ADMIN_PASSKEY_REQUIRED,
-- lib/access.js, lib/auth.js).
--
-- A session records when it was proven with a passkey: a passkey sign-in, a
-- passkey re-confirmation (reauth, the passkey answer of a sensitive action),
-- the registration of a passkey, or a manager handover from such a session.
-- NULL means no proof. The column is recorded whether or not the switch is on.
--
-- The one-time code that lets an admin with no passkey set one up (mailed to
-- the account's address) is a token of purpose 'passkey_code' (db/010 table).
--
-- Run as ov_owner after 071. Idempotent. One transaction. Safe under the
-- running backend: the old purposes stay valid, the constraint only widens,
-- and a session without the column is still a session (lib/auth.js checks it).
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE auth.app_sessions ADD COLUMN IF NOT EXISTS passkey_at timestamptz;
ALTER TABLE auth.app_tokens DROP CONSTRAINT IF EXISTS app_tokens_purpose_check;
ALTER TABLE auth.app_tokens
  ADD CONSTRAINT app_tokens_purpose_check
  CHECK (purpose IN ('reset', 'confirm', 'manager_profile', 'passkey_code'));
COMMIT;
