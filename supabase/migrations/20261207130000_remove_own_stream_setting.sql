-- Takes back own_stream_url (added by 20261207120000_own_stream_setting, since
-- removed from the repository): the church's own Cloudflare stream was undone
-- on 7 December 2026 and the Watch Live page uses Facebook and YouTube only.
delete from public.site_settings where setting_key = 'own_stream_url';
