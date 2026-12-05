# Content to add

Everything the website still needs from the church. Nothing here has been made up. Until each item is filled in, the site shows a dashed `[ADD: ...]` note or an empty grey photo space in its place.

Last checked: 1 December 2026.

## 1. Admin > Settings

Type these in once and every page picks them up.

### Contact details

- [ ] **Address.** Shown on 11 pages: the footer, the Contact page and the home Visit band. Each line you type shows on its own line.
- [ ] **Phone number.** Same places as the address.
- [ ] **Contact email.** Same places as the address.
- [ ] **Helpline number.** Shown on the Contact page. If there is none, leave it empty and tell me, and I'll remove the line.
- [ ] **Service times.** Check that they match: Sunday worship 8:00 am to 11:30 am, Wednesday Bible study 6:30 pm to 8:30 pm, Friday prayer meeting 6:30 pm to 9:00 pm.

### Home page

- [ ] **District and Area** (under Church details). The home page says "We are in the ... District, ... Area." Type only the names, without the words District and Area.
- [ ] **Welcome message.** The first paragraph of the home page. A draft is already there. Change it if the wording isn't right.
- [ ] **Mission statement.** Shown on the home page and the About page. Use the official Church of Pentecost wording.
- [ ] **Vision statement.** Same places as the mission statement, also in the official wording.
- [ ] **Our history** (under About). The About page's "Our History": the year the assembly started, how it began, and its district and area. Leave a blank line between paragraphs.
- [ ] **Featured verse: text and reference.** The verse band on the home page only appears once both are filled in.

### Watch live

- [ ] **YouTube channel link**
- [ ] **YouTube live video ID**, when you stream
- [ ] **Facebook page or live link**. The Facebook page used now is facebook.com/cop.rtwc.
- [ ] **Next broadcast:** name, date and time
- [ ] **Link to a recent service**

### Announcement bar (optional)

- [ ] Announcement text and link, plus the "Show on the website" tick box.

## 2. Admin sections

- [ ] **Leadership.** Add each person with their role so they appear on the About page:
  - Resident Pastor: name, two or three sentences about them, and a photo. The photo shows up in place of the grey space.
  - Pastor's wife (optional)
  - Presiding Elder
  - Church Secretary
  - Elders
  - Deacons and deaconesses
- [ ] **Ministries.** For each ministry, add the **meeting day and time**. Ministries without one show `[ADD: day and time]`. Add the leaders and photos as well.
- [ ] **Sermons.** Add at least one sermon. Until then the home page and the Sermons page say no sermons have been posted.
- [ ] **Events.** Add upcoming events. The home page shows the next three.
- [ ] **Media / Gallery.** Upload photos for the Gallery page.

## 3. Photos to upload

Upload these in **Admin > Settings > Photos**. Each shows on the website as soon as you save. The sizes are the smallest that will look sharp; a photo is cropped to fill its space, so keep the main subject near the middle.

| Photo | Where it appears | Size (px) |
|---|---|---|
| Main photo (optional) | Top of the home page. Without one, the current congregation photo stays | 2048 × 1365 |
| The congregation at worship (upright) | Home page, Mission and Vision | 1200 × 1500 |
| Sermons picture | Home page, Sermons band (the newest sermon's own thumbnail wins when it has one) | 1600 × 900 |
| The church building | About page, Our History | 1600 × 1067 |
| Link preview picture | Shown when someone shares a link to the site; changes the next time the site is published | 1200 × 630 |
| Resident Pastor and other leaders | About page; upload in **Admin > Leadership** | 800 × 1000 |
| Sermon thumbnails | Sermons page; upload in **Admin > Sermons** | 1600 × 900 |
| Ministry icons | Ministries page; upload in **Admin > Ministries** | square |

The Gallery page shows the photos posted on the church's Facebook page, so new photos go there.

Use only real photos of Royal Temple Worship Centre, and only with permission from the people in them.

## 4. Text I need from you

These can't be set in the admin. They're written into the page files, so send me the words and I'll add them.

- [ ] **Statement of Faith / Tenets.** About page. This must be copied from an official Church of Pentecost source, not from memory. Tell me where to take it from.

## 5. Things to confirm

- [ ] **Home page photo** (`assets/images/hero.jpg`). Does it show members of Royal Temple Worship Centre? If not, send a replacement, at least 2048 × 1365 px, landscape.
- [ ] **Web address (domain).** Connect the church's domain in Render (the site's Settings > Custom Domains). The build then puts it in every page, so links shared on WhatsApp or Facebook show the title, description and sharing image, and makes the sitemap for Google.
- [ ] **Time zone note.** The service times say "All times are GMT". Is that right?

## 5b. Privacy policy and terms of use

`privacy.html` and `terms.html` describe what the website really does. Before relying on them:

- [ ] **Who handles privacy requests:** the name or role (for example the Church Secretary), in `privacy.html`.
- [ ] **How long information is kept:** messages, prayer requests and newsletter addresses, in `privacy.html`.
- [ ] **Have both pages read by someone qualified,** for example against Ghana's Data Protection Act, 2012 (Act 843). They are not legal advice.
- [ ] **Update the privacy policy** if the site starts collecting or sharing anything new, such as Google Analytics.

## 6. Before the site goes live (technical)

The database is ready: the website now runs on Supabase, and the nine ministries from the old site are already in it (each still needs its meeting time, see section 2). What is left is setting up Supabase and Render: the checklist is under "Everything to add in Supabase" in `supabase/README.md`.
