# Royal Temple Worship Centre website

Website of The Church of Pentecost, Royal Temple Worship Centre.

- Public pages: the `.html` files in this folder, with `css/` and `js/`.
- Admin pages: `admin/` (log in at `/admin`).
- Data, admin sign-in, the forms, the live and gallery feeds, the calendar feed and
  backups: **Supabase**, project `rtwc`. Everything about it is in `supabase/README.md`:
  the database migrations, the three Edge Functions (`forms`, `feeds`, `backups`), who
  can do what, and the secrets to set.
- Hosting: **Vercel**, from this repository, at `https://royal-temple-worship-centre.vercel.app`. `vercel.json`
  sets the build, the security headers and the `/admin` redirect. The build (`tools/build-site.mjs`) publishes only the pages and the
  `css`, `js`, `assets` and `admin` folders, never the docs, migrations or tools.

There is no server of our own any more. The Node/Express/MySQL/Redis server that used to
be in `server/` was replaced on 1 December 2026; it is in the git history if it is ever
needed.

## Putting the site on Vercel

1. On vercel.com (the free Hobby plan): Add New > Project > Import the GitHub
   repository `NeilAlbert/RTWC`. Name the project `royal-temple-worship-centre`.
   Vercel reads `vercel.json`, so leave Framework Preset as "Other" and the build
   settings as they are.
2. Deploy. Every push to `main` deploys again, and other branches get preview links.
3. Optional: add the church's domain under the project's Settings > Domains, and set
   `SITE_URL` to it under Settings > Environment Variables.
4. In Supabase, under Edge Functions > Secrets, set `ALLOWED_ORIGINS` to the site's
   address (for example `https://example.org,https://www.example.org`), so only the
   website can send the forms.

Before publishing, check the site locally: run `node tools/check-syntax.mjs` and
`node tools/build-site.mjs`, then serve the `dist/` folder with any static server.

## The admin

| Page | What it does |
| --- | --- |
| Log in | Email and password, checked by Supabase Auth. Only users listed as admins get in |
| Dashboard | Five counts, the 5 newest unread messages, the next 3 events and the last backup |
| Sermons | Add, edit, delete and search sermons |
| Events | Add, edit and delete events. Shows upcoming, past or all |
| Ministries | Add, edit and delete ministries. One that still has leaders cannot be deleted |
| Leadership | Add, edit and delete leaders, their roles, photos and order |
| Media | Every uploaded image, where it is used, and Delete for one that is not used |
| Messages | Messages from the Contact page. Opening a new one marks it read. Status, search, delete |
| Prayer Requests | The same for prayer requests. A private one shows only "Private" until it is opened, and is not searched |
| Newsletter | Subscribers, search, remove, and "Export as CSV" of the whole list |
| Settings | Church details, service times, page text, live stream links and the site announcement |
| Account | The admin name and email, and "Change password" |
| Backups | Make, download, delete and restore encrypted backups, and the automatic monthly backup |
| Site status | Whether Supabase answers, and the state of the backups |

The CSV export puts a `'` in front of any cell that starts with `=`, `+`, `-` or `@`, so
a spreadsheet shows it as text instead of running it as a formula.

A login lasts until the tab is closed, or until 30 minutes pass without a click or key
press. Changing the password signs out every other browser.

### Adding an admin, or a forgotten password

Admins are Supabase Auth users listed in the `admins` table. To add one, follow "Adding
an admin" in `supabase/README.md`. A forgotten password is reset in the Supabase
dashboard: Authentication > Users > the user > Send password recovery, or set a new one
there. A password you still know can be changed in Admin > Account.

### If the login fails

| Message on the login page | Meaning |
| --- | --- |
| Invalid email or password | The email or the password is wrong. Reset it in the Supabase dashboard. |
| This account is not an admin of this website. | The user exists in Supabase but is not in the `admins` table. |
| Too many attempts. Please try again in a few minutes. | Supabase's own sign-in limit. Wait a few minutes. |
| Cannot reach the server. Please try again. | Supabase could not be reached, or the project is paused (free projects pause after a week without visitors; restore it in the Supabase dashboard). |

### Uploaded photos

Photos uploaded in the admin go to the `media` bucket in Supabase Storage under a random
name (JPEG, PNG or WebP, 5 MB at most). Removing a photo from a form does not delete the
file: delete it on the Media page.

### Backups

Admin > Backups makes an encrypted backup of the content (never the admin accounts),
downloads it to your device, restores from it, and can make one every month by itself.
Automatic backups need the `BACKUP_PASSPHRASE` secret in Supabase. Keep downloaded copies
and their passphrases somewhere other than Supabase: a lost passphrase cannot be
recovered. Details are in `supabase/README.md`.

## Where to edit content

| Content | Where |
| --- | --- |
| Address, phone, helpline, email, service times, welcome message, mission, vision | Admin > Settings |
| YouTube and Facebook links, live status, next broadcast, recent service link | Admin > Settings |
| District and area | `index.html` |
| History, statement of faith | `about.html` |
| Resident Pastor, Presiding Elder, secretary, elders, deacons, ministry leaders | Admin > Leadership |
| Ministries and their meeting times | Admin > Ministries |
| Sermons (Sermons page, and the newest one on the home page) | Admin > Sermons |
| Events | Admin > Events |
| The announcement bar above the header | Admin > Settings > Site announcement |
| Gallery photos | the church Facebook page, through the `feeds` function |

Anything shown on the site as `[ADD: ...]` in a dashed box is a fact that still has to be
supplied; `CONTENT-TO-ADD.md` lists them all. Comments marked `VERIFY` flag content that
must be checked before the site goes live.

If Supabase cannot be reached, the pages still load. Church details fall back to the text
in the HTML, and the events, gallery, live and form sections say that they could not load.

## Photos

Real photos go in `assets/images/`. Grey boxes on the site keep the space for a photo
that has not been supplied; `CONTENT-TO-ADD.md` lists each one with its file name and size.

To use a supplied photo, replace the `<div class="photo-slot ...">` block with an `<img>`
that has `src`, a plain `alt` sentence, `width`, `height` and `loading="lazy"`.

## Live streaming

YouTube live detection uses the `YOUTUBE_API_KEY` secret. Facebook live detection and the
gallery use `FACEBOOK_PAGE_ID` and `FB_PAGE_ACCESS_TOKEN`. They are Supabase secrets used
only by the `feeds` function, never put in browser code. The Watch Live page embeds a
stream when the provider allows it and otherwise links to it.

## Search engines and link previews

Every public page has a unique title and description in its HTML. When Vercel builds
the site, `tools/build-site.mjs` also fills the `<!-- seo:head -->` line in each public
page with:

- a canonical link, `og:url` and a share image (`assets/images/hero.jpg`);
- on the home page, a Church description (JSON-LD) with the address, phone and email
  from Admin > Settings. Empty settings and `[ADD: ...]` placeholders are left out.

It also writes `sitemap.xml` with the public pages and adds a `Sitemap:` line to
`robots.txt`. The address used is Vercel's main address for the project, or `SITE_URL`
when that is set in Vercel (Settings > Environment Variables), for example to use the
church's own domain. The Church details are read at build time, so after changing the
address, phone or email in the admin, redeploy in Vercel (Deployments > Redeploy).
A new public page needs the `<!-- seo:head -->` line to be listed in the sitemap.
After going live, submit `https://<site-domain>/sitemap.xml` in Google Search Console.

## Event calendar

The Events page shows the calendar feed address, served by the `feeds` function at
`https://wczpdntfozlrfrjyvwdc.supabase.co/functions/v1/feeds/events/calendar.ics`.
Calendar apps refresh subscriptions on their own schedule, so new events may take a while
to appear.
