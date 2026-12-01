/* The Supabase project this website uses, shared by the public pages and /admin.
   The anon key is meant to be public: it can only do what the row level security
   rules in supabase/migrations allow a visitor or a signed-in admin to do. The
   service role key must never be put in this file or anywhere in the browser. */
window.RTWC_SUPABASE = Object.freeze({
  url: 'https://wczpdntfozlrfrjyvwdc.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndjenBkbnRmb3pscmZyanl2d2RjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjc0NTgsImV4cCI6MjExMTcwMzQ1OH0.CeVkK0ZQl8KZheq9oeoJQ8GQ-rC71RqGP1fwy6yw_bI',
});
