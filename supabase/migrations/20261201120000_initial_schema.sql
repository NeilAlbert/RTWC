-- =============================================================================
-- ROYAL TEMPLE WORSHIP CENTRE (THE CHURCH OF PENTECOST): SUPABASE SCHEMA
-- Phase 1 of the move from MySQL (server/schema.sql) to Supabase.
--
-- Who can do what:
--   * Visitors (anon) read sermons, events, ministries, leadership and the public
--     site settings. They cannot read or write anything else directly; the
--     contact, prayer and newsletter forms go through Edge Functions (Phase 3).
--   * Admins are Supabase Auth users listed in public.admins. They can read and
--     change everything below.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helpers, kept out of the public API schema.
-- -----------------------------------------------------------------------------
create schema if not exists private;
grant usage on schema private to anon, authenticated;

-- -----------------------------------------------------------------------------
-- admins: which Supabase Auth users may use /admin. Rows are added by the
-- service role (a setup script), never from the browser.
-- -----------------------------------------------------------------------------
create table public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  created_at timestamptz not null default now()
);

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()));
$$;

revoke all on function private.is_admin() from public;
grant execute on function private.is_admin() to anon, authenticated;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- sermons
-- -----------------------------------------------------------------------------
create table public.sermons (
  id            bigint generated always as identity primary key,
  title         text not null check (char_length(title) between 1 and 255),
  speaker       text not null check (char_length(speaker) between 1 and 120),
  description   text,
  video_url     text check (char_length(video_url) <= 500),
  thumbnail_url text check (char_length(thumbnail_url) <= 500),
  sermon_date   date not null,
  created_at    timestamptz not null default now()
);
create index sermons_speaker_idx on public.sermons (speaker);
create index sermons_date_idx on public.sermons (sermon_date desc);

-- -----------------------------------------------------------------------------
-- events
-- -----------------------------------------------------------------------------
create table public.events (
  id          bigint generated always as identity primary key,
  title       text not null check (char_length(title) between 1 and 255),
  description text,
  event_date  date not null,
  event_time  text check (char_length(event_time) <= 50),
  location    text check (char_length(location) <= 255),
  category    text not null default 'other'
              check (category in ('convention', 'revival', 'camp_meeting', 'anniversary', 'other')),
  created_at  timestamptz not null default now()
);
create index events_date_idx on public.events (event_date);
create index events_category_idx on public.events (category);

-- -----------------------------------------------------------------------------
-- ministries
-- -----------------------------------------------------------------------------
create table public.ministries (
  id            bigint generated always as identity primary key,
  name          text not null check (char_length(name) between 1 and 150),
  slug          text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 160),
  description   text,
  meeting_time  text check (char_length(meeting_time) <= 150), -- the "Meets:" line
  icon_url      text check (char_length(icon_url) <= 500),
  display_order integer not null default 0,                     -- lowest first
  created_at    timestamptz not null default now()
);
create index ministries_order_idx on public.ministries (display_order, name);

-- -----------------------------------------------------------------------------
-- leadership
-- -----------------------------------------------------------------------------
create table public.leadership (
  id            bigint generated always as identity primary key,
  name          text not null check (char_length(name) between 1 and 150),
  role          text not null
                check (role in ('pastor', 'pastors_wife', 'presiding_elder', 'secretary',
                                'elder', 'deacon', 'deaconess', 'ministry_leader')),
  ministry_id   bigint references public.ministries (id) on delete set null,
  photo_url     text check (char_length(photo_url) <= 500),
  bio           text,
  display_order integer not null default 0,
  created_at    timestamptz not null default now()
);
create index leadership_role_idx on public.leadership (role);
create index leadership_ministry_idx on public.leadership (ministry_id);

-- -----------------------------------------------------------------------------
-- contact_messages, prayer_requests, newsletter_subscribers: written by Edge
-- Functions with the service role; read and managed by admins.
-- -----------------------------------------------------------------------------
create table public.contact_messages (
  id         bigint generated always as identity primary key,
  name       text not null check (char_length(name) between 1 and 150),
  email      text not null check (char_length(email) between 3 and 255),
  message    text not null check (char_length(message) between 1 and 5000),
  status     text not null default 'new' check (status in ('new', 'read', 'responded')),
  created_at timestamptz not null default now()
);
create index contact_messages_status_idx on public.contact_messages (status, created_at desc);

create table public.prayer_requests (
  id           bigint generated always as identity primary key,
  name         text not null check (char_length(name) between 1 and 150),
  request_text text not null check (char_length(request_text) between 1 and 5000),
  is_private   boolean not null default false,
  status       text not null default 'new' check (status in ('new', 'prayed_for')),
  created_at   timestamptz not null default now()
);
create index prayer_requests_status_idx on public.prayer_requests (status, created_at desc);

create table public.newsletter_subscribers (
  id            bigint generated always as identity primary key,
  email         text not null check (char_length(email) between 3 and 255),
  subscribed_at timestamptz not null default now()
);
create unique index newsletter_subscribers_email_key on public.newsletter_subscribers (lower(email));

-- -----------------------------------------------------------------------------
-- site_settings: church details and live stream links, edited in Admin >
-- Settings. Rows with is_public = false (the backup options) are admin-only.
-- -----------------------------------------------------------------------------
create table public.site_settings (
  setting_key   text primary key check (char_length(setting_key) between 1 and 100),
  setting_value text not null default '',
  is_public     boolean not null default true,
  updated_at    timestamptz not null default now()
);

create trigger site_settings_set_updated_at
  before update on public.site_settings
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- backup_runs: one row per backup made on the Backups page. The files live in
-- the private "backups" storage bucket, never in the database.
-- -----------------------------------------------------------------------------
create table public.backup_runs (
  id              bigint generated always as identity primary key,
  kind            text not null check (kind in ('manual', 'automatic', 'pre_restore')),
  period_key      text check (period_key ~ '^\d{4}-\d{2}$'),
  status          text not null default 'running' check (status in ('running', 'success', 'failed')),
  filename        text not null unique check (char_length(filename) <= 120),
  size_bytes      bigint,
  includes_images boolean not null default false,
  table_counts    jsonb,
  image_count     integer not null default 0,
  sha256          text check (sha256 ~ '^[0-9a-f]{64}$'),
  error_message   text check (char_length(error_message) <= 255),
  attempts        smallint not null default 1,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  downloaded_at   timestamptz,
  deleted_at      timestamptz,
  unique (kind, period_key)
);
create index backup_runs_status_idx on public.backup_runs (status);
create index backup_runs_started_idx on public.backup_runs (started_at desc);

-- =============================================================================
-- Row level security
-- =============================================================================
alter table public.admins                 enable row level security;
alter table public.sermons                enable row level security;
alter table public.events                 enable row level security;
alter table public.ministries             enable row level security;
alter table public.leadership             enable row level security;
alter table public.contact_messages       enable row level security;
alter table public.prayer_requests        enable row level security;
alter table public.newsletter_subscribers enable row level security;
alter table public.site_settings          enable row level security;
alter table public.backup_runs            enable row level security;

-- admins: an admin can see the admin list; nobody changes it from the browser.
create policy "Admins can read admins"
  on public.admins for select to authenticated
  using ((select private.is_admin()));

-- Public content: anyone can read, admins can change.
create policy "Anyone can read sermons"     on public.sermons    for select to anon, authenticated using (true);
create policy "Anyone can read events"      on public.events     for select to anon, authenticated using (true);
create policy "Anyone can read ministries"  on public.ministries for select to anon, authenticated using (true);
create policy "Anyone can read leadership"  on public.leadership for select to anon, authenticated using (true);

create policy "Admins can add sermons"      on public.sermons    for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can edit sermons"     on public.sermons    for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete sermons"   on public.sermons    for delete to authenticated using ((select private.is_admin()));

create policy "Admins can add events"       on public.events     for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can edit events"      on public.events     for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete events"    on public.events     for delete to authenticated using ((select private.is_admin()));

create policy "Admins can add ministries"   on public.ministries for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can edit ministries"  on public.ministries for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete ministries" on public.ministries for delete to authenticated using ((select private.is_admin()));

create policy "Admins can add leaders"      on public.leadership for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can edit leaders"     on public.leadership for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete leaders"   on public.leadership for delete to authenticated using ((select private.is_admin()));

-- Inbox tables: admins only. Visitors write through Edge Functions.
create policy "Admins can read messages"    on public.contact_messages for select to authenticated using ((select private.is_admin()));
create policy "Admins can edit messages"    on public.contact_messages for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete messages"  on public.contact_messages for delete to authenticated using ((select private.is_admin()));

create policy "Admins can read prayer requests"   on public.prayer_requests for select to authenticated using ((select private.is_admin()));
create policy "Admins can edit prayer requests"   on public.prayer_requests for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete prayer requests" on public.prayer_requests for delete to authenticated using ((select private.is_admin()));

create policy "Admins can read subscribers"   on public.newsletter_subscribers for select to authenticated using ((select private.is_admin()));
create policy "Admins can delete subscribers" on public.newsletter_subscribers for delete to authenticated using ((select private.is_admin()));

-- Settings: visitors see public keys only; admins see and change all of them.
create policy "Anyone can read public settings"
  on public.site_settings for select to anon, authenticated
  using (is_public or (select private.is_admin()));
create policy "Admins can add settings"
  on public.site_settings for insert to authenticated with check ((select private.is_admin()));
create policy "Admins can edit settings"
  on public.site_settings for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- Backups: admins only.
create policy "Admins can read backup runs"
  on public.backup_runs for select to authenticated using ((select private.is_admin()));
create policy "Admins can edit backup runs"
  on public.backup_runs for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- =============================================================================
-- Storage: "media" holds photos and thumbnails (public to read), "backups"
-- holds backup files (admins only).
-- =============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('media', 'media', true, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  ('backups', 'backups', false, 52428800, null)
on conflict (id) do nothing;

create policy "Admins can list media"
  on storage.objects for select to authenticated
  using (bucket_id = 'media' and (select private.is_admin()));
create policy "Admins can upload media"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (select private.is_admin()));
create policy "Admins can replace media"
  on storage.objects for update to authenticated
  using (bucket_id = 'media' and (select private.is_admin()))
  with check (bucket_id = 'media' and (select private.is_admin()));
create policy "Admins can delete media"
  on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (select private.is_admin()));

create policy "Admins can read backups"
  on storage.objects for select to authenticated
  using (bucket_id = 'backups' and (select private.is_admin()));
create policy "Admins can delete backups"
  on storage.objects for delete to authenticated
  using (bucket_id = 'backups' and (select private.is_admin()));

-- =============================================================================
-- Every setting key. No church facts are seeded: they are typed in by the church
-- in Admin > Settings (see CONTENT-TO-ADD.md). VERIFY: the service times below
-- were on the earlier site and are unconfirmed. Re-running never overwrites.
-- =============================================================================
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('welcome_message', '', true),
  ('service_times', E'Sunday worship service: 8:00 am to 11:30 am\nWednesday Bible study: 6:30 pm to 8:30 pm\nFriday prayer meeting: 6:30 pm to 9:00 pm', true),
  ('church_address', '', true),
  ('phone_number', '', true),
  ('helpline_number', '', true),
  ('email', '', true),
  ('mission_statement', '', true),
  ('vision_statement', '', true),
  ('youtube_channel_url', '', true),
  ('youtube_live_video_id', '', true),
  ('facebook_live_url', '', true),
  ('preferred_default_platform', 'youtube', true),
  ('live_status_override', '', true),
  ('next_service_title', '', true),
  ('next_service_date', '', true),
  ('next_service_time', '', true),
  ('previous_broadcast_url', '', true),
  ('announcement_enabled', '0', true),
  ('announcement_text', '', true),
  ('announcement_link', '', true),
  -- The home page hides the featured verse until both are replaced.
  ('featured_verse_text', '[ADD: verse text]', true),
  ('featured_verse_ref', '[ADD: reference]', true),
  -- Automatic monthly backup (Admin > Backups). Not sent to visitors.
  ('backup_auto_enabled', '0', false),
  ('backup_keep_auto', '6', false),
  ('backup_auto_images', '0', false)
on conflict (setting_key) do nothing;
