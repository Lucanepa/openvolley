-- 067_region_admins.sql: regional competition admins
--
-- Owner 2026-12-08: "add the figure of regional competition admin that can do
-- admin but for the region only". The owner's choices: for the clubs and games
-- of its region(s) a regional admin
--   * is a club manager of every club (members, invite codes, licence lists,
--     teams and team managers, contact address, the clubs' sign-up requests),
--   * picks the clubs' managers (the Clubs tab, the account page's box),
--   * releases and reopens the official matches of the region's games,
--   * gives and takes the scorer role (not referee, not admin);
-- appointed by an admin on the account page.
--
--   region_admins (region, user_id)   one row per account and region
--                                      (clubs.region, db/065: "SVRZ", ...)
--   club_manager_access (club_id, user_id, via)
--       who acts as a manager of a club: its club_managers ('club') and the
--       admins of its region ('region'). The checks that let a manager in
--       read it; club_managers stays the list of the club's own managers.
--
-- profiles.roles holds 'region_admin' while the account has a row here
-- (written with the rows by lib/regionAdmins.js, the only writer; like
-- 'club_manager' it is not granted by hand and makes the account not pending).
--
-- Safe while the old backend serves: a new table and a view nothing of it
-- reads. Idempotent; one transaction (scripts/migrate.mjs). roles.sql: no
-- change (ov_app's default privileges cover new tables and views).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.region_admins (
  region     text        NOT NULL CHECK (region ~ '^[A-Z]{2,8}$'),
  user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  added_by   uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (region, user_id)
);
CREATE INDEX IF NOT EXISTS region_admins_user_idx ON public.region_admins (user_id);
COMMENT ON TABLE public.region_admins IS
  'Regional competition admins: club manager of every club of the region, its official matches, the scorer role (db/067).';

CREATE OR REPLACE VIEW public.club_manager_access AS
  SELECT cm.club_id, cm.user_id, 'club'::text AS via FROM public.club_managers cm
  UNION ALL
  SELECT c.id, ra.user_id, 'region'::text FROM public.region_admins ra JOIN public.clubs c ON c.region = ra.region;
COMMENT ON VIEW public.club_manager_access IS
  'Who acts as a manager of a club: its own managers and the admins of its region (db/067).';

-- the grants ov_app's default privileges give, here too for a database whose owner ran this by hand
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ov_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.region_admins TO ov_app;
    GRANT SELECT ON public.club_manager_access TO ov_app;
  END IF;
END $$;

COMMIT;
