-- 062_schedule_region.sql: the Swiss Volley region of each schedule game
--
-- Owner 2026-12-04: the schedule takes Bern-Solothurn (SVRBESO) next to
-- Zürich (SVRZ), for Volley Solothurn, and Match setup's "Load official match"
-- filters by region. The sync (lib/vmSync.js) writes
--   svrz_games.region: the Game Center region the game was read from
--   ("SVRZ", "SVRBESO", "SV" for Swiss Volley's national competitions, ...),
--   upper-case letters, or NULL.
-- Every row stored so far came from SVRZ (the login search, then SVRZ's league
-- calendars, then the Game Center with VM_GAME_CENTER_REGIONS=SVRZ), so they
-- get 'SVRZ'.
--
-- Safe while the old backend serves: it neither writes nor reads the column
-- (its upsert names its own columns, so new rows of it stay NULL until the
-- next sync of the new backend). Idempotent; one transaction
-- (scripts/migrate.mjs); waits at most lock_timeout for svrz_games.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.svrz_games') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.svrz_games ADD COLUMN IF NOT EXISTS region text;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.svrz_games'::regclass AND conname = 'svrz_games_region_check') THEN
    ALTER TABLE public.svrz_games ADD CONSTRAINT svrz_games_region_check
      CHECK (region IS NULL OR region ~ '^[A-Z]{2,8}$');
  END IF;
  UPDATE public.svrz_games SET region = 'SVRZ' WHERE region IS NULL;
  COMMENT ON COLUMN public.svrz_games.region IS
    'The Swiss Volley region the game was read from (SVRZ, SVRBESO, SV = national, ...; db/062). Public.';
END $$;

COMMIT;
