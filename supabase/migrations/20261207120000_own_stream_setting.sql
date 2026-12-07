-- The church's own live stream: a Cloudflare Stream live input that OBS
-- broadcasts to with the church's own stream key. The value is one of the
-- input's playback links (https://customer-<code>.cloudflarestream.com/<id>/...),
-- set in Admin > Settings > Live stream; empty keeps the Watch Live page on
-- Facebook and YouTube only. The stream key itself stays in Cloudflare and is
-- never stored here. Re-running never overwrites a saved value.
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('own_stream_url', '', true)
on conflict (setting_key) do nothing;
