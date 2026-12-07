-- 063_club_sv_numbers.sql: Swiss Volley club numbers on the schedule and on
-- the clubs, so a club's teams join it by themselves
--
-- Owner 2026-12-07: "check on game center if teams have a club id so we can
-- link clubs/teams automatically", then "Go for it". Every team of the Game
-- Center's games carries its club: teams.home.clubId ("907926") and
-- teams.home.clubCaption ("Volley Solothurn"). Until now the sync kept the
-- team name only, and an admin ticked each club's teams by hand.
--
--   svrz_games.club_home_number / club_away_number   the Swiss Volley club
--     number of each side (digits), written by the sync (lib/vmSync.js) from
--     a Game Center read; NULL from the other sources and on rows not synced
--     since this file. Public data (svrz.ch shows it), but not on the
--     anonymous /api/db list (lib/publicColumns.js): nothing reads it there.
--   svrz_games.club_home_name / club_away_name       the club's name there
--   clubs.sv_club_number   the Swiss Volley club the club is (one at most, and
--     one club per number). With it set, every schedule team of that number
--     joins the club's teams (club_teams) when the admin saves the club and
--     after each sync (lib/vmSync.js attachClubTeams): additive only, a team
--     that plays for another club already stays there.
--
-- Safe while the old backend serves: it neither writes nor reads the columns
-- (its upsert names its own columns). Idempotent; one transaction
-- (scripts/migrate.mjs); waits at most lock_timeout for svrz_games and clubs.
-- roles.sql: no change (ov_app's table grants cover new columns).
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.svrz_games') IS NOT NULL THEN
    ALTER TABLE public.svrz_games
      ADD COLUMN IF NOT EXISTS club_home_number text,
      ADD COLUMN IF NOT EXISTS club_home_name text,
      ADD COLUMN IF NOT EXISTS club_away_number text,
      ADD COLUMN IF NOT EXISTS club_away_name text;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.svrz_games'::regclass AND conname = 'svrz_games_club_numbers_check') THEN
      ALTER TABLE public.svrz_games ADD CONSTRAINT svrz_games_club_numbers_check
        CHECK ((club_home_number IS NULL OR club_home_number ~ '^[0-9]{1,10}$')
           AND (club_away_number IS NULL OR club_away_number ~ '^[0-9]{1,10}$'));
    END IF;
    CREATE INDEX IF NOT EXISTS svrz_games_club_home_number_idx ON public.svrz_games (club_home_number) WHERE club_home_number IS NOT NULL;
    CREATE INDEX IF NOT EXISTS svrz_games_club_away_number_idx ON public.svrz_games (club_away_number) WHERE club_away_number IS NOT NULL;
    COMMENT ON COLUMN public.svrz_games.club_home_number IS 'The home team''s Swiss Volley club number (Game Center clubId; db/063). Public.';
    COMMENT ON COLUMN public.svrz_games.club_away_number IS 'The away team''s Swiss Volley club number (Game Center clubId; db/063). Public.';
  END IF;

  IF to_regclass('public.clubs') IS NOT NULL THEN
    ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS sv_club_number text;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clubs'::regclass AND conname = 'clubs_sv_club_number_check') THEN
      ALTER TABLE public.clubs ADD CONSTRAINT clubs_sv_club_number_check
        CHECK (sv_club_number IS NULL OR sv_club_number ~ '^[0-9]{1,10}$');
    END IF;
    CREATE UNIQUE INDEX IF NOT EXISTS clubs_sv_club_number_uidx ON public.clubs (sv_club_number) WHERE sv_club_number IS NOT NULL;
    COMMENT ON COLUMN public.clubs.sv_club_number IS
      'The Swiss Volley club number; its schedule teams join the club by themselves (db/063).';
  END IF;
END $$;

COMMIT;
