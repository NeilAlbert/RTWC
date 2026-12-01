-- =============================================================================
-- Fix for restore_content() (20261201170000_backups.sql).
-- Supabase's API refuses a DELETE that has no WHERE clause (the pg-safeupdate
-- extension), and the backups Edge Function calls this function through the API,
-- so the first restore stopped with error 21000 before changing anything.
-- Each delete now says "where true": it still empties the whole table, on purpose.
-- =============================================================================
create or replace function public.restore_content(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  counts jsonb;
begin
  delete from public.leadership where true;
  delete from public.ministries where true;
  delete from public.sermons where true;
  delete from public.events where true;
  delete from public.contact_messages where true;
  delete from public.prayer_requests where true;
  delete from public.newsletter_subscribers where true;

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
