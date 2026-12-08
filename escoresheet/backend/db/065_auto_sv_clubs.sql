-- 065_auto_sv_clubs.sql: every Swiss Volley member club exists by itself,
-- with its region
--
-- Owner 2026-12-08: "All clubs are there automatically, no more manual club
-- name etc", then "add the region to clubs and teams". The schedule sync
-- (lib/vmSync.js ensureSvClubs) now:
--   1. gives an older club without a Swiss Volley number the number of its
--      teams (all of them one club number, no other club has it), else of
--      its name;
--   2. creates a club for every member club number of the schedule that no
--      club has (named as Swiss Volley names it; a name another club has
--      gets the number added). Not the "999…" numbers: Swiss Volley's
--      placeholders for recreational teams without a member club (owner
--      2026-12-08: real clubs only);
--   3. keeps clubs.region the region the club's games are in (the most
--      frequent).
-- Then attachClubTeams adds each club's teams (db/063).
--
--   clubs.region   the Swiss Volley region code ("SVRZ", "SVRBESO", …;
--                  svrz_games.region, db/062), NULL when unknown
--
-- Safe while the old backend serves: it neither writes nor reads the column.
-- Idempotent; one transaction (scripts/migrate.mjs). roles.sql: no change.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.clubs') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS region text;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clubs'::regclass AND conname = 'clubs_region_check') THEN
    ALTER TABLE public.clubs ADD CONSTRAINT clubs_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2,8}$');
  END IF;
  CREATE INDEX IF NOT EXISTS clubs_region_idx ON public.clubs (region) WHERE region IS NOT NULL;
  COMMENT ON COLUMN public.clubs.region IS
    'The Swiss Volley region of the club''s games (the most frequent; db/065), kept by the schedule sync.';
END $$;

COMMIT;
