-- =============================================================================
-- Phase 3: rate limits for the public forms (contact, prayer request, newsletter).
-- The "forms" Edge Function adds one row per submission and refuses a sixth from
-- the same visitor within 15 minutes, as the Node server's Redis limiter did.
-- Visitors are stored only as a salted SHA-256 hash of their IP address. Rows
-- older than a day are deleted by the function itself.
-- Only the service role (the Edge Function) reads or writes this table: RLS is
-- on and there are no policies, so the browser can do nothing with it.
-- =============================================================================
create table public.form_rate_limits (
  id         bigint generated always as identity primary key,
  form       text not null check (form in ('contact', 'prayer', 'newsletter')),
  visitor    text not null check (visitor ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

create index form_rate_limits_lookup_idx on public.form_rate_limits (form, visitor, created_at desc);
create index form_rate_limits_created_idx on public.form_rate_limits (created_at);

alter table public.form_rate_limits enable row level security;
revoke all on public.form_rate_limits from anon, authenticated;
