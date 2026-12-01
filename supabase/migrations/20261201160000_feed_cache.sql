-- =============================================================================
-- Phase 4: a small cache for the "feeds" Edge Function (Facebook live status and
-- photos, YouTube live status), replacing the Node server's Redis cache.
-- Each answer is kept until fresh_until; when Facebook or YouTube fails, an
-- answer is still served until stale_until, so a short outage is not noticed.
-- Only the service role (the Edge Function) reads or writes this table.
-- =============================================================================
create table public.feed_cache (
  cache_key   text primary key check (char_length(cache_key) <= 200),
  value       jsonb not null,
  fresh_until timestamptz not null,
  stale_until timestamptz not null,
  updated_at  timestamptz not null default now()
);

create index feed_cache_stale_idx on public.feed_cache (stale_until);

alter table public.feed_cache enable row level security;
revoke all on public.feed_cache from anon, authenticated;
