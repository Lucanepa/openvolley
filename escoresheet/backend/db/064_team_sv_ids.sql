-- 064_team_sv_ids.sql: the Swiss Volley team id of each schedule side
--
-- Owner 2026-12-08: "Can we have the clubs and teams with their id?", shown
-- in the Manager. The Game Center gives each team its id (teams.home.teamId,
-- "7644"). A team name is not unique: Volley Solothurn plays twelve teams
-- that are all called "Volley Solothurn", one per league, each with its own
-- id. The Manager shows the ids of a club's teams (lib/clubs.js); the club
-- rule, club_teams and team managers still go by name (db/018, db/023).
--
--   svrz_games.team_home_sv_id / team_away_sv_id   digits, written by the
--     sync (lib/vmSync.js) from a Game Center read; NULL from the other
--     sources and on rows not synced since this file. Public data, not on the
--     anonymous /api/db list (lib/publicColumns.js).
--
-- Safe while the old backend serves: it neither writes nor reads the columns.
-- Idempotent; one transaction (scripts/migrate.mjs); waits at most
-- lock_timeout for svrz_games. roles.sql: no change.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.svrz_games') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.svrz_games
    ADD COLUMN IF NOT EXISTS team_home_sv_id text,
    ADD COLUMN IF NOT EXISTS team_away_sv_id text;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.svrz_games'::regclass AND conname = 'svrz_games_team_sv_ids_check') THEN
    ALTER TABLE public.svrz_games ADD CONSTRAINT svrz_games_team_sv_ids_check
      CHECK ((team_home_sv_id IS NULL OR team_home_sv_id ~ '^[0-9]{1,10}$')
         AND (team_away_sv_id IS NULL OR team_away_sv_id ~ '^[0-9]{1,10}$'));
  END IF;
  COMMENT ON COLUMN public.svrz_games.team_home_sv_id IS 'The home team''s Swiss Volley team id (Game Center teamId; db/064). Public.';
  COMMENT ON COLUMN public.svrz_games.team_away_sv_id IS 'The away team''s Swiss Volley team id (Game Center teamId; db/064). Public.';
END $$;

COMMIT;
