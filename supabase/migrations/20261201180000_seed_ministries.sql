-- =============================================================================
-- The nine ministries that used to be typed into ministries.html and the home
-- page, so Admin > Ministries starts with them. Replaces the Node server's
-- one-time import (server/scripts/importMinistries.js, removed with the server).
--
-- The text is copied exactly from that script, which copied it from
-- ministries.html as it was on 18 Nov 2026. The slugs are the anchors the site
-- already used (ministries.html#choir), so old links keep working. No ministry
-- had a meeting time, a leader or an image, so those stay empty. display_order
-- keeps the old page order in steps of 10, so a new ministry can go between two.
--
-- Safe to run again: a ministry whose slug or name (ignoring case) is already
-- there is left exactly as the admin changed it.
-- =============================================================================
insert into public.ministries (name, slug, description, display_order)
select v.name, v.slug, v.description, v.display_order
from (values
  ('Men''s Ministry (PEMEM)', 'pemem', 'The fellowship for the men of the assembly.', 10),
  ('Women''s Ministry', 'womens', 'The fellowship for the women of the assembly.', 20),
  ('Youth Ministry', 'pyfm', 'For the teenagers and young adults of the assembly.', 30),
  ('PENSA (Pentecost Students and Associates)', 'pensa', 'For students in secondary and tertiary schools.', 40),
  ('Children''s Ministry', 'children', 'Sunday school and Bible teaching for the children of the assembly.', 50),
  ('Choir and Praise Team', 'choir', 'Leads the singing at our services.', 60),
  ('Evangelism Ministry', 'evangelism', 'Leads the assembly''s outreach and follows up with new converts.', 70),
  ('Ushers', 'ushering', 'Welcome people to our services and help them find a seat.', 80),
  ('Prayer Force', 'prayer', 'Meets to pray for the assembly and for prayer requests sent to the church.', 90)
) as v(name, slug, description, display_order)
where not exists (
  select 1 from public.ministries m where m.slug = v.slug or lower(m.name) = lower(v.name)
);
