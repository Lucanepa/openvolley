-- 070_drop_invite_codes.sql: invite codes are gone (owner decision 19.12.2026).
-- New people get access only by signing up and asking for roles (sign-up
-- requests, db/025), which an admin, regional admin, club manager or team
-- manager approves. Nothing is granted by a code or a link any more, so the
-- server answers the old paths 410 OV_INVITES_REMOVED and nothing reads or
-- writes these two tables.
--
-- This drops them with their constraints, indexes and grants (the redemptions
-- first: they point at the codes). audit_log rows with action 'invite.*' stay
-- as history: the audit trail is never rewritten. Idempotent; one transaction
-- (scripts/migrate.mjs). By hand:
--   docker exec -i ov-postgres psql -X -U ov_owner -d openvolley -v ON_ERROR_STOP=1 < db/070_drop_invite_codes.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The operator's views on them first (roles.sql: ov_read one per table,
-- ov_write the writable ones). roles.sql rebuilds both schemas after every
-- migration run, from the tables that exist, so they do not come back.
DROP VIEW IF EXISTS ov_read.invite_redemptions;
DROP VIEW IF EXISTS ov_read.invite_codes;
DROP VIEW IF EXISTS ov_write.invite_codes;
DROP TABLE IF EXISTS public.invite_redemptions;
DROP TABLE IF EXISTS public.invite_codes;

COMMIT;
