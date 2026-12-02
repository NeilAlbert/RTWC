// tools/build-site.mjs: copies the files visitors may see into dist/, which
// Vercel publishes (see vercel.json), and adds what search engines and link
// previews need.
//
// Only these are copied, the same list the old Node server served: the public
// pages (*.html at the top level), robots.txt, and the css, js, assets and admin
// folders. Everything else in the repository (supabase/, docs, tools, dotfiles)
// stays out of the published site.
//
// Search engines and link previews (what server/utils/seo.js did on the old
// server, now done once per deploy):
// - Each public page has a <!-- seo:head --> line in its <head>. It becomes the
//   canonical link, og:url and the share image, all as full addresses. The home
//   page also gets a Church description (JSON-LD) from the public settings in
//   Supabase; a setting that is empty or still "[ADD: ...]" is left out.
// - dist/sitemap.xml lists the public pages, and robots.txt gets a Sitemap: line.
// The site's address is SITE_URL when set (for a custom domain), otherwise the
// main address Vercel gives every build (VERCEL_PROJECT_PRODUCTION_URL), so preview
// builds point search engines at the real site too. Without either, the line is removed and no
// sitemap is made, as before. Church details change only on the next deploy.
//
// Run it with: node tools/build-site.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const FOLDERS = ['css', 'js', 'assets', 'admin'];

const MARKER = '<!-- seo:head -->';
const CHURCH_NAME = 'Royal Temple Worship Centre';
const FACEBOOK_PAGE = 'https://www.facebook.com/cop.rtwc';
/** The picture shown when a page is shared: a real photo of the congregation. */
const SHARE_IMAGE = {
  path: '/assets/images/hero.jpg',
  width: 2048,
  height: 1365,
  alt: 'Members of the congregation seated in the church hall during a service.',
};

// ---------------------------------------------------------------------------
// Copying
// ---------------------------------------------------------------------------
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

const pages = readdirSync(root).filter((name) => (name.endsWith('.html') || name === 'robots.txt') && statSync(join(root, name)).isFile());
pages.forEach((name) => cpSync(join(root, name), join(out, name)));

// Dotfiles (such as .gitkeep) are left out.
FOLDERS.forEach((folder) => {
  cpSync(join(root, folder), join(out, folder), {
    recursive: true,
    filter: (source) => !source.split(/[\\/]/).pop().startsWith('.'),
  });
});

// ---------------------------------------------------------------------------
// Search engines and link previews
// ---------------------------------------------------------------------------
/** The site's address without a trailing slash, or '' when there is none or it is not a bare http(s) address. */
function siteUrl() {
  const vercel = (process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  const raw = (process.env.SITE_URL || (vercel ? `https://${vercel}` : '')).trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const bare = (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash;
    if (!['http:', 'https:'].includes(url.protocol) || !bare || url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

const pagePath = (file) => (file === 'index.html' ? '/' : `/${file}`);

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The public settings from Supabase, or null when they cannot be read (the build goes on without them). */
async function publicSettings() {
  try {
    const config = readFileSync(join(root, 'js', 'supabase-config.js'), 'utf8');
    const url = (config.match(/url:\s*'([^']+)'/) || [])[1];
    const key = (config.match(/anonKey:\s*'([^']+)'/) || [])[1];
    if (!url || !key) return null;
    const response = await fetch(`${url}/rest/v1/site_settings?select=setting_key,setting_value&is_public=is.true`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const settings = {};
    (await response.json()).forEach((row) => { settings[row.setting_key] = row.setting_value; });
    return settings;
  } catch (error) {
    console.warn(`The home page's Church details were left out: the settings could not be read (${error.message}).`);
    return null;
  }
}

/** A setting that is filled in, or '' when it is empty or still an [ADD: ...] placeholder. */
function filled(settings, key) {
  const value = settings && typeof settings[key] === 'string' ? settings[key].trim() : '';
  return /^\[ADD/i.test(value) ? '' : value;
}

/** The Church description for the home page: only facts the admin has entered, plus what every page already shows. */
function churchJsonLd(base, settings) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Church',
    name: CHURCH_NAME,
    url: `${base}/`,
    logo: `${base}/assets/images/logo.jpg`,
    image: `${base}${SHARE_IMAGE.path}`,
    parentOrganization: { '@type': 'Organization', name: 'The Church of Pentecost' },
    sameAs: [FACEBOOK_PAGE],
  };
  const address = filled(settings, 'church_address');
  const phone = filled(settings, 'phone_number');
  const email = filled(settings, 'email');
  const youtube = filled(settings, 'youtube_channel_url');
  if (address) data.address = address.replace(/\s*\n\s*/g, ', ');
  if (phone) data.telephone = phone;
  if (email) data.email = email;
  if (/^https?:\/\//i.test(youtube)) data.sameAs.push(youtube);
  return JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
}

function headTags(file, base, settings) {
  const url = `${base}${pagePath(file)}`;
  const lines = [
    `<link rel="canonical" href="${escapeXml(url)}">`,
    `<meta property="og:url" content="${escapeXml(url)}">`,
    `<meta property="og:image" content="${escapeXml(base + SHARE_IMAGE.path)}">`,
    `<meta property="og:image:width" content="${SHARE_IMAGE.width}">`,
    `<meta property="og:image:height" content="${SHARE_IMAGE.height}">`,
    `<meta property="og:image:alt" content="${escapeXml(SHARE_IMAGE.alt)}">`,
  ];
  if (file === 'index.html') lines.push(`<script type="application/ld+json">\n${churchJsonLd(base, settings)}\n  </script>`);
  return lines.join('\n  ');
}

const base = siteUrl();
const seoPages = pages.filter((file) => file.endsWith('.html') && readFileSync(join(out, file), 'utf8').includes(MARKER));
const settings = base && seoPages.includes('index.html') ? await publicSettings() : null;

seoPages.forEach((file) => {
  const path = join(out, file);
  const html = readFileSync(path, 'utf8');
  writeFileSync(path, base
    ? html.replace(MARKER, headTags(file, base, settings))
    : html.replace(new RegExp(`[ \\t]*${MARKER}\\r?\\n?`), ''));
});

if (base) {
  const ordered = [...seoPages].sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)));
  const urls = ordered.map((file) => `  <url>\n    <loc>${escapeXml(base + pagePath(file))}</loc>\n  </url>`).join('\n');
  writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  const robotsPath = join(out, 'robots.txt');
  if (existsSync(robotsPath)) {
    writeFileSync(robotsPath, `${readFileSync(robotsPath, 'utf8').replace(/\s*$/, '')}\n\nSitemap: ${base}/sitemap.xml\n`);
  }
}

console.log(`dist/ is ready: ${pages.length} pages and the ${FOLDERS.join(', ')} folders.`
  + (base ? ` Search tags for ${base} on ${seoPages.length} pages, with sitemap.xml.` : ' No site address (SITE_URL or VERCEL_PROJECT_PRODUCTION_URL), so no search tags or sitemap.'));
