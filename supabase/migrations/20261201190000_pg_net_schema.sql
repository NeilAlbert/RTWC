-- =============================================================================
-- pg_net was created in the public schema by 20261201170000_backups.sql. Supabase's
-- security advisor asks for extensions to live in the extensions schema instead.
-- pg_net cannot be moved, so it is dropped and created again there. Its functions
-- stay in the net schema, so the cron job (net.http_post) does not change.
-- =============================================================================
drop extension if exists pg_net;
create extension if not exists pg_net with schema extensions;
