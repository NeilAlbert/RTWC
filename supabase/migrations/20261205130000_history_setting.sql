-- A short history of the assembly, shown under "Our History" on the About page
-- and edited in Admin > Settings > About. A blank line starts a new paragraph.
-- Empty until the church types it in. Re-running never overwrites a saved value.
insert into public.site_settings (setting_key, setting_value, is_public) values
  ('church_history', '', true)
on conflict (setting_key) do nothing;
