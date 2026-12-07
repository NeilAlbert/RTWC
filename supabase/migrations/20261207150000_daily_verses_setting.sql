-- Daily verses: a list of Bible references, one per line (for example
-- "John 4:23-24"), set in Admin > Settings > Featured verse. Each day the home
-- page shows the next one, going round the list, with its King James words
-- fetched by the "feeds" Edge Function (GET /functions/v1/feeds/verse/today).
-- Empty keeps the verse typed in by hand. Re-running never overwrites a saved value.
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('daily_verses', '', true)
on conflict (setting_key) do nothing;
