-- =============================================================================
-- Phase 5: backups on Supabase (the "backups" Edge Function).
--
-- * backup_runs (from the first migration) lists every backup; the encrypted
--   files are in the private "backups" bucket under runs/.
-- * backup_restore_sessions holds a restore in progress for 15 minutes: the
--   uploaded or chosen file, whether it was checked, and how the restore ended.
-- * restore_content() replaces every content table in one transaction, so a
--   restore either finishes completely or changes nothing.
-- * backup_cron_key is a random value that only the database and the Edge
--   Function can read. The hourly cron job sends it, so nobody else can start
--   the automatic backup.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Restore sessions (service role only)
-- -----------------------------------------------------------------------------
create table public.backup_restore_sessions (
  id            text primary key check (id ~ '^[a-f0-9]{32}$'),
  user_id       uuid not null references auth.users (id) on delete cascade,
  source        text not null check (source in ('upload', 'saved')),
  storage_path  text not null check (storage_path ~ '^(restore-uploads|runs)/[A-Za-z0-9._-]+$'),
  backup_run_id bigint references public.backup_runs (id) on delete set null,
  size_bytes    bigint not null default 0,
  inspected     boolean not null default false,
  job_status    text check (job_status in ('running', 'success', 'failed')),
  job_step      text,
  job_message   text,
  job_images    jsonb,
  pre_restore_id bigint,
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);
create index backup_restore_sessions_expires_idx on public.backup_restore_sessions (expires_at);

alter table public.backup_restore_sessions enable row level security;
revoke all on public.backup_restore_sessions from anon, authenticated;

-- -----------------------------------------------------------------------------
-- The key the cron job uses to start the automatic backup (service role only)
-- -----------------------------------------------------------------------------
create table public.backup_cron_key (
  id  boolean primary key default true check (id),
  key text not null
);
insert into public.backup_cron_key (key) values (encode(extensions.gen_random_bytes(32), 'hex'));

alter table public.backup_cron_key enable row level security;
revoke all on public.backup_cron_key from anon, authenticated;

-- -----------------------------------------------------------------------------
-- Admins may upload a file to restore from, into restore-uploads/ only.
-- -----------------------------------------------------------------------------
create policy "Admins can upload restore files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'backups' and (storage.foldername(name))[1] = 'restore-uploads' and (select private.is_admin()));

-- -----------------------------------------------------------------------------
-- restore_content(payload): replaces the content tables with the rows in
-- payload, a JSON object of table name to an array of rows. Runs as one
-- transaction. The admins table and the backup_* settings are never touched.
-- Only the service role (the Edge Function) may call it.
-- -----------------------------------------------------------------------------
create or replace function public.restore_content(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  counts jsonb;
begin
  delete from public.leadership;
  delete from public.ministries;
  delete from public.sermons;
  delete from public.events;
  delete from public.contact_messages;
  delete from public.prayer_requests;
  delete from public.newsletter_subscribers;

  insert into public.ministries overriding system value
    select * from jsonb_populate_recordset(null::public.ministries, coalesce(payload->'ministries', '[]'));
  insert into public.leadership overriding system value
    select * from jsonb_populate_recordset(null::public.leadership, coalesce(payload->'leadership', '[]'));
  insert into public.sermons overriding system value
    select * from jsonb_populate_recordset(null::public.sermons, coalesce(payload->'sermons', '[]'));
  insert into public.events overriding system value
    select * from jsonb_populate_recordset(null::public.events, coalesce(payload->'events', '[]'));
  insert into public.contact_messages overriding system value
    select * from jsonb_populate_recordset(null::public.contact_messages, coalesce(payload->'contact_messages', '[]'));
  insert into public.prayer_requests overriding system value
    select * from jsonb_populate_recordset(null::public.prayer_requests, coalesce(payload->'prayer_requests', '[]'));
  insert into public.newsletter_subscribers overriding system value
    select * from jsonb_populate_recordset(null::public.newsletter_subscribers, coalesce(payload->'newsletter_subscribers', '[]'));

  -- Settings: only keys that exist here are changed, and never the backup options.
  update public.site_settings s
     set setting_value = r.setting_value
    from jsonb_populate_recordset(null::public.site_settings, coalesce(payload->'site_settings', '[]')) r
   where s.setting_key = r.setting_key
     and s.setting_key not like 'backup\_%';

  -- New rows after a restore must not reuse an id from the backup.
  perform setval(pg_get_serial_sequence('public.ministries', 'id'), coalesce((select max(id) from public.ministries), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.leadership', 'id'), coalesce((select max(id) from public.leadership), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.sermons', 'id'), coalesce((select max(id) from public.sermons), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.events', 'id'), coalesce((select max(id) from public.events), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.contact_messages', 'id'), coalesce((select max(id) from public.contact_messages), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.prayer_requests', 'id'), coalesce((select max(id) from public.prayer_requests), 0) + 1, false);
  perform setval(pg_get_serial_sequence('public.newsletter_subscribers', 'id'), coalesce((select max(id) from public.newsletter_subscribers), 0) + 1, false);

  select jsonb_build_object(
    'ministries', (select count(*) from public.ministries),
    'leadership', (select count(*) from public.leadership),
    'sermons', (select count(*) from public.sermons),
    'events', (select count(*) from public.events),
    'contact_messages', (select count(*) from public.contact_messages),
    'prayer_requests', (select count(*) from public.prayer_requests),
    'newsletter_subscribers', (select count(*) from public.newsletter_subscribers)
  ) into counts;
  return counts;
end;
$$;

revoke all on function public.restore_content(jsonb) from public, anon, authenticated;
grant execute on function public.restore_content(jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- The hourly check for the automatic monthly backup. The Edge Function decides
-- whether one is due; this only knocks on its door with the cron key.
-- -----------------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'rtwc-automatic-backup',
  '7 * * * *',
  $cron$
    select net.http_post(
      url := 'https://wczpdntfozlrfrjyvwdc.supabase.co/functions/v1/backups/cron',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-backup-cron', (select key from public.backup_cron_key)
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  $cron$
);
