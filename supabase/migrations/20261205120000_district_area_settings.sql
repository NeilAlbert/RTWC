-- The church's District and Area in The Church of Pentecost, shown in the home
-- page's opening lines ("We are in the ... District, ... Area.") and edited in
-- Admin > Settings > Church details. Empty until the church types them in.
-- Re-running never overwrites a value already saved.
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('church_district', '', true),
  ('church_area', '', true)
on conflict (setting_key) do nothing;
