-- 069_region_settings.sql: a region's own settings, first "Sponsors on clothing"
--
-- Owner 2026-12-19: "in the competition manager let me switch yes or no for
-- sponsorship on clothing (e.g. Zurich games no, Innerschweiz yes)". One row
-- per Swiss Volley region (svrz_games.region / clubs.region, db/062 / db/065)
-- whose choice was set in the manager (Settings); a region without a row
-- keeps the default: SVRI Yes, every other region No (lib/regionAdmins.js
-- SPONSORS_DEFAULT_YES, the app's rule before this file).
--
--   region_settings (region, sponsors_on_clothing, changed_by, changed_at)
--
-- Yes: the scorer app asks, per team, whether it wears sponsors, in the
-- matches filled from the region's schedule games (frontend
-- domain/sponsors.js); the answer is kept on the match (match_info
-- sponsors_asked), so a later change here leaves matches already set up alone.
-- Admins change every region, a regional admin (db/067) its own; each change
-- is audited (audit_log 'region.sponsors').
--
-- Safe while the old backend serves: a new table nothing of it reads.
-- Idempotent; one transaction (scripts/migrate.mjs). roles.sql: no change
-- (ov_app's default privileges cover new tables).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.region_settings (
  region                text        PRIMARY KEY CHECK (region ~ '^[A-Z]{2,8}$'),
  sponsors_on_clothing  boolean     NOT NULL,
  changed_by            uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_at            timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.region_settings IS
  'A Swiss Volley region''s settings set in the manager: sponsors_on_clothing (db/069). No row: the default (SVRI yes, others no).';

-- the grants ov_app's default privileges give, here too for a database whose owner ran this by hand
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ov_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.region_settings TO ov_app;
  END IF;
END $$;

COMMIT;
