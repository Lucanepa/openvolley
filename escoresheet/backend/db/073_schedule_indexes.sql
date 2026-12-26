-- 073_schedule_indexes.sql: indexes for the schedule (svrz_games) lookups that
-- scanned the whole table
--
-- Speed pass 2026-12-26. svrz_games has one row per game number (all regions,
-- all seasons: tens of thousands of rows, written only by the schedule sync)
-- and was searched in three ways nothing indexed:
--
--   1. a team's games: lib/teams.js scheduleOf / licences / clubs / savedTeams
--      filter `lower(btrim(team_home)) = $1 OR lower(btrim(team_away)) = $1`
--      (or `= ANY(...)`). A function of the column cannot use a plain index, so
--      every call (the My teams page, the club API's /games once per team,
--      the licence and club checks) read the whole table.
--   2. a day or a window of games: the manager's official-games list and the
--      calendar filter `datetime >= $1 AND datetime < $2` and sort by
--      `datetime, game_number`, with the sort done after the scan.
--
-- datetime is text (ISO, as the sync stores it), so the range and the sort are
-- by text and the index matches them exactly.
--
-- Write cost: svrz_games is written by the sync (an upsert per game, a few
-- hundred changed rows per run); three small indexes are nothing next to that.
--
-- Safe while the old backend serves: indexes only, no query changes meaning.
-- Idempotent; one transaction (scripts/migrate.mjs), so not CONCURRENTLY: the
-- build of each takes well under a second on this table and the schedule sync
-- (the only writer) waits at most lock_timeout.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS svrz_games_team_home_key_idx ON public.svrz_games (lower(btrim(team_home)));
CREATE INDEX IF NOT EXISTS svrz_games_team_away_key_idx ON public.svrz_games (lower(btrim(team_away)));
CREATE INDEX IF NOT EXISTS svrz_games_datetime_idx ON public.svrz_games (datetime, game_number);

COMMIT;
