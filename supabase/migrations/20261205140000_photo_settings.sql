-- The site's fixed photos, uploaded in Admin > Settings > Photos. Each value is
-- the address of an image in the public "media" bucket, or empty for the
-- built-in photo (the home photo) or the empty space kept for one (the rest).
-- Photos of people and things that have their own admin section stay there:
-- leaders in Leadership, sermon thumbnails in Sermons, ministry icons in
-- Ministries. Re-running never overwrites a saved value.
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('photo_home_hero', '', true),
  ('photo_home_congregation', '', true),
  ('photo_home_sermon', '', true),
  ('photo_church_building', '', true),
  ('photo_share', '', true)
on conflict (setting_key) do nothing;
