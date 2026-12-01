# Supabase

The website runs on Supabase: the database, admin sign-in, photo storage, the three public forms, the live and gallery feeds, the calendar feed and backups. The pages themselves are served by Netlify (`netlify.toml`). The old Node/MySQL/Redis server was removed on 1 December 2026.

- Project: `rtwc` (ref `wczpdntfozlrfrjyvwdc`), London region (`eu-west-2`), free plan.
- Database changes are in `migrations/`, oldest first. Apply new ones in order; never edit one that has already been applied.

## Phases

1. **Database (done 1 December 2026).** The ten tables from `server/schema.sql` rebuilt in Postgres, access rules, the `media` and `backups` storage buckets, and every setting key.
2. **Admin (done 1 December 2026).** Sign-in with Supabase Auth; admin pages read and write Supabase through `admin/js/supabaseBackend.js`, which answers the paths the Node server used; uploads go to the `media` bucket. Backups answer "not available yet" until they are rebuilt.
3. **Public site (done 1 December 2026).** `js/data.js` answers the public pages' old `/api/...` reads from Supabase's REST API with the anon key. The contact, prayer and newsletter forms go to the `forms` Edge Function (`functions/forms`), which keeps the hidden trap field, allows 5 sends per form per visitor per 15 minutes (`form_rate_limits`, IPs stored only as salted hashes), and emails alerts through Gmail on port 465 when its secrets are set. The live stream, gallery and Church of Pentecost news still call `/api` until Phase 4.
4. **Feeds (done 1 December 2026).** The `feeds` Edge Function (`functions/feeds`, deployed with JWT checks off because calendar apps cannot send a key and everything it serves is public) answers the Facebook live status and photos, the YouTube live status, and the events calendar feed (`/functions/v1/feeds/events/calendar.ics`). Facebook and YouTube answers are cached in `feed_cache`. The Church of Pentecost news endpoint was not moved: no page used it.
5. **Backups and hosting (done 1 December 2026).** The `backups` Edge Function rebuilds Admin > Backups (see Backups below). `netlify.toml` and `tools/build-site.mjs` publish the site on Netlify. The Node server, MySQL and Redis were removed, and the nine ministries from the old site were added by `20261201180000_seed_ministries.sql`.

## Who can do what

| | Visitors | Admins |
|---|---|---|
| Sermons, events, ministries, leadership | read | read, add, change, delete |
| Site settings | read the public ones | read and change all, including the backup options |
| Contact messages, prayer requests, newsletter list | nothing (forms go through Edge Functions) | read, change status, delete |
| Backup runs and the `backups` bucket | nothing | read and delete (making and restoring go through the `backups` function); upload a file to restore into `restore-uploads/` |
| `media` bucket (photos) | view the files | upload, replace, delete |

An admin is a Supabase Auth user with a row in `public.admins`. Rows are added with the service role, never from the browser.

## Adding an admin

1. In the Supabase dashboard: Authentication > Users > Add user > Create new user, with a password of at least 12 characters and Auto Confirm User ticked.
2. Add them to the admin list (SQL editor):

```sql
insert into public.admins (user_id, name)
select id, 'Their name' from auth.users where lower(email) = lower('their@email.example');
```

Public sign-ups should stay turned off (Authentication > Sign In / Providers).

## Sign in with Google or Apple (admin)

The admin login page shows "Continue with Google" and "Continue with Apple" only for the providers switched on in Supabase. They are for **existing admins only**: with "Allow new users to sign up" off, Supabase refuses anyone without an account, and an account that is not in `public.admins` is signed out with "This account is not an admin of this website". Supabase links a Google or Apple sign-in to the admin account with the **same email address**, so each admin must use a Google or Apple account with the email of their admin account. The password stays: it is still needed to restore a backup and to change the password.

**Both providers use these addresses**

| What | Value |
|---|---|
| Callback (redirect) URL | `https://wczpdntfozlrfrjyvwdc.supabase.co/auth/v1/callback` |
| Site address | `https://royal-temple-worship-centre.netlify.app` |

In Supabase, Authentication > URL Configuration: set **Site URL** to the site address, and add `https://royal-temple-worship-centre.netlify.app/admin/login.html` to **Redirect URLs** (add the custom domain's `/admin/login.html` too when there is one).

**Google** (free)

1. Google Cloud Console (console.cloud.google.com): create a project, for example "RTWC website".
2. APIs & Services > OAuth consent screen: User type External. App name "Royal Temple Worship Centre admin", your support email, authorised domains `supabase.co` and `netlify.app`. Scopes: email, profile, openid. Add each admin's Gmail under Test users, or publish the app.
3. APIs & Services > Credentials > Create credentials > OAuth client ID > Web application. Authorised JavaScript origins: the site address. Authorised redirect URIs: the callback URL above.
4. Supabase > Authentication > Sign In / Providers > Google: switch on, paste the Client ID and Client Secret, save.

**Apple** (needs the Apple Developer Program, about US$99 a year)

1. developer.apple.com > Certificates, Identifiers & Profiles > Identifiers: make an App ID with "Sign in with Apple" ticked, then a **Services ID** (for example `org.royaltemple.admin`) with "Sign in with Apple" ticked. Configure it: primary App ID the one just made, domain `wczpdntfozlrfrjyvwdc.supabase.co`, return URL the callback URL above.
2. Keys: make a key with "Sign in with Apple", download the `.p8` file once, and note its Key ID and your Team ID.
3. Supabase > Authentication > Sign In / Providers > Apple: switch on. Client ID = the Services ID. Secret Key = a signed secret made from the `.p8` file, Key ID, Team ID and Services ID (Supabase's Apple guide links a generator). Save.
4. **Apple's secret expires after 6 months.** Put a reminder in the calendar to make a new one and paste it in Supabase, or "Continue with Apple" stops working.
5. When signing in, choose **Share My Email**. "Hide My Email" gives a relay address that does not match the admin account.

## Facebook and YouTube

Set these under Edge Functions > Secrets. They are the same values as `FB_PAGE_ACCESS_TOKEN`, `PAGE_ID` and `YOUTUBE_API_KEY` in `server/.env`. Until they are set, the live page says it could not check and the gallery points to Facebook.

| Secret | Value |
|---|---|
| `FB_PAGE_ACCESS_TOKEN` | A Facebook Page access token for the church page |
| `FACEBOOK_PAGE_ID` | The page's numeric id |
| `YOUTUBE_API_KEY` | A YouTube Data API v3 key |

## Email alerts from the forms

Set these in the Supabase dashboard under Edge Functions > Secrets. Until they are set, the forms still work and the alerts are skipped.

| Secret | Value |
|---|---|
| `GMAIL_USER` | The Gmail address that sends the alerts |
| `GMAIL_APP_PASSWORD` | A Gmail app password for that account (Google Account > Security > 2-Step Verification > App passwords), never the normal password |
| `ADMIN_NOTIFICATION_EMAIL` | Where alerts go. Leave unset to send them to `GMAIL_USER` |
| `ALLOWED_ORIGINS` | Optional. The site's addresses, comma separated, so only the website can send the forms |

A private prayer request is never put in an email; the alert only says one arrived.

## Backups

The `backups` Edge Function (`functions/backups`) runs Admin > Backups. It is deployed with JWT checks off so the hourly cron job can reach it, and it checks for a signed-in admin on every other request.

- A backup is one `.rtwcbackup` file in the private `backups` bucket (`runs/`): the rows of every content table, and the uploaded photos when chosen. Never the admin accounts or the list of backups.
- It is encrypted with AES-256-GCM, with a key made from the passphrase by PBKDF2-SHA256 (600,000 rounds) and a new random salt per file. A wrong passphrase and a damaged file are told apart and reported plainly. A lost passphrase cannot be recovered by anyone.
- A restore needs the file checked with its passphrase, the admin password and the word RESTORE. It first makes a "Before restore" safety backup (the newest 3 are kept), then `restore_content()` replaces every content table in one transaction, so it either finishes or changes nothing. The admin accounts and the automatic backup settings are never touched. Photos are only added, never overwritten.
- The automatic monthly backup: the cron job `rtwc-automatic-backup` calls the function every hour at :07 with a key only the database knows (`backup_cron_key`). From 02:00 UTC on the 1st it makes the month's backup, retries a failed one an hour later up to 3 times, emails `ADMIN_NOTIFICATION_EMAIL` when one fails, and deletes automatic backups beyond the number to keep.
- Backups made by the old Node server (MySQL) cannot be restored here.

## Everything to add in Supabase

Project `rtwc`, in the Supabase dashboard. Nothing below goes in the repository.

**Authentication**

- [ ] Authentication > Sign In / Providers: turn off **Allow new users to sign up**.
- [ ] Authentication > URL Configuration: set **Site URL** to the website's address once it is on Netlify (used by password recovery emails).
- [ ] Optional: Authentication > Emails > SMTP Settings: send Supabase's own emails (password recovery) through the same Gmail account. Without it, Supabase's built-in sender is limited to a few emails an hour.

**Edge Functions > Secrets**

| Secret | Used by | What it is |
|---|---|---|
| `GMAIL_USER` | forms, backups | The Gmail address that sends alerts |
| `GMAIL_APP_PASSWORD` | forms, backups | A Gmail app password for it (Google Account > Security > 2-Step Verification > App passwords) |
| `ADMIN_NOTIFICATION_EMAIL` | forms, backups | Where alerts go. Optional: without it they go to `GMAIL_USER` |
| `FB_PAGE_ACCESS_TOKEN` | feeds | Facebook Page access token for the church page (the value from the old `server/.env`) |
| `FACEBOOK_PAGE_ID` | feeds | The page's numeric id (`PAGE_ID` in the old `server/.env`) |
| `YOUTUBE_API_KEY` | feeds | YouTube Data API v3 key (from the old `server/.env`) |
| `BACKUP_PASSPHRASE` | backups | At least 12 characters, for automatic backups. Generate one and keep it in a password manager: without it the automatic backups cannot be opened |
| `ALLOWED_ORIGINS` | forms | The website's address(es), comma separated, once it is on Netlify |

**After the secrets are set**

- [ ] Admin > Backups: switch on the automatic monthly backup.
- [ ] Send a test message on the Contact page and check the alert arrives in Gmail.
- [ ] Open Watch Live and Gallery and check they load.

**Keep an eye on**

- Free projects pause after about a week with no visitors. Once the site is live, visits keep it awake. If it pauses, restore it in the dashboard.
- Free projects have no downloadable daily database backups. Download a backup from Admin > Backups regularly; the dashboard reminds you after 35 days.
