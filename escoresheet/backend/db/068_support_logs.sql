-- 068_support_logs.sql: the technical log (lib/supportLogs.js, docs/diagnostics-mode.md).
--
-- Owner, 2026-12-08: "a technical log that logs every button, click, press etc
-- for debugging reasons"; then: always on for signed-in devices, "Send to
-- support" on every device, both kept 90 days ("it's not for reselling or ad
-- or anything, just debugging"). Two tables:
--
--   click_log     the always-on light log of signed-in devices, uploaded in the
--                 background (POST /api/click-log): one row per line, the
--                 kinds ui.click, ui.key, dialog.open / dialog.close, action.*
--                 (scorer actions) and page.* (load, hide, show,
--                 reload_request, error, rejection, resource_error). The line
--                 as the device masked it (frontend src/diagnostics/redact.js),
--                 `d` masked again on the server. Read in the manager's
--                 Activity tab (admins, "What": clicks and screens).
--   support_logs  "Send to support" (POST /api/support/logs, signed in or
--                 not): the device's diagnostics log as one gzipped JSONL
--                 text (at most 20,000 lines, 3 MiB before gzip), the
--                 person's note and a reference code shown to them. Read in
--                 the manager's Errors tab (super admins; a download is
--                 audited support_log.read).
--
-- Never a PIN, password, token, typed text, name or number (masked on the
-- device; click_log's data again here). No IP address (the rate limits keep
-- it in memory). The account only from the request's own verified session.
--
-- Retention (supportLogs.purge, daily): 90 days for both, from the moment on
-- the device (click_log.client_ts; lines older than that are not taken) and
-- from the upload (support_logs.created_at). Account deletion: both go
-- (ON DELETE CASCADE, lib/auth.js ownedTables). Not on the /api/db allowlist.
--
-- Safe while the old backend serves: new tables nothing of it reads.
-- Idempotent; one transaction (scripts/migrate.mjs). roles.sql: no change
-- (ov_app's default privileges cover new tables).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.click_log (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),                 -- received
  client_ts    timestamptz NOT NULL,
  account_id   uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id    text        CHECK (device_id IS NULL OR length(device_id) <= 64),
  app          text        NOT NULL DEFAULT 'indoor' CHECK (app IN ('indoor', 'beach')),
  tool         text        NOT NULL DEFAULT 'scorer' CHECK (tool IN ('scorer', 'manager')),
  app_version  text        CHECK (app_version IS NULL OR length(app_version) <= 32),
  platform     text        CHECK (platform IS NULL OR length(platform) <= 24),
  -- the page load and the line's number in it (the device's sid / seq)
  sid          text        NOT NULL CHECK (sid ~ '^[a-z0-9]{1,12}$'),
  seq          integer     NOT NULL CHECK (seq >= 0),
  -- the user action (click or key) the line follows, counted per load
  act          integer     NOT NULL DEFAULT 0 CHECK (act >= 0),
  kind         text        NOT NULL CHECK (kind ~ '^[a-z]+\.[a-z_]+$' AND length(kind) <= 48),
  data         jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(data) <= 4096)
);
-- a batch sent again (an answer lost on the way) is taken once
CREATE UNIQUE INDEX IF NOT EXISTS click_log_line_uidx ON public.click_log (account_id, sid, seq);
-- the Activity tab: one account's or one device's lines, or all, newest first
CREATE INDEX IF NOT EXISTS click_log_account_idx ON public.click_log (account_id, client_ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS click_log_device_idx  ON public.click_log (device_id, client_ts DESC, id DESC) WHERE device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS click_log_ts_idx      ON public.click_log (client_ts, id);
COMMENT ON TABLE public.click_log IS
  'The technical log of signed-in devices (db/068, lib/supportLogs.js): taps, keys, dialogs, scorer actions, page loads and errors, masked; 90 days.';

CREATE TABLE IF NOT EXISTS public.support_logs (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  reference    text        NOT NULL UNIQUE CHECK (reference ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}$'),
  -- only from the request's own verified session, never from the body
  account_id   uuid        REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id    text        CHECK (device_id IS NULL OR length(device_id) <= 64),
  app          text        NOT NULL DEFAULT 'indoor' CHECK (app IN ('indoor', 'beach')),
  tool         text        NOT NULL DEFAULT 'scorer' CHECK (tool IN ('scorer', 'manager')),
  app_version  text        CHECK (app_version IS NULL OR length(app_version) <= 32),
  platform     text        CHECK (platform IS NULL OR length(platform) <= 24),
  note         text        CHECK (note IS NULL OR length(note) <= 500),
  line_count   integer     NOT NULL CHECK (line_count >= 0),
  bytes        integer     NOT NULL CHECK (bytes >= 0),
  lines_gz     bytea       NOT NULL CHECK (octet_length(lines_gz) <= 4194304)
);
CREATE INDEX IF NOT EXISTS support_logs_created_idx ON public.support_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS support_logs_account_idx ON public.support_logs (account_id) WHERE account_id IS NOT NULL;
COMMENT ON TABLE public.support_logs IS
  '"Send to support" (db/068, lib/supportLogs.js): a device''s diagnostics log sent by the person, gzipped JSONL, with a note and a reference; 90 days.';

-- the grants ov_app's default privileges give, here too for a database whose owner ran this by hand
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ov_app') THEN
    GRANT SELECT, INSERT, DELETE ON public.click_log TO ov_app;
    GRANT SELECT, INSERT, DELETE ON public.support_logs TO ov_app;
  END IF;
END $$;

COMMIT;
