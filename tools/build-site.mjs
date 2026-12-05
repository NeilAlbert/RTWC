// tools/build-site.mjs: copies the files visitors may see into dist/, which
// Render publishes (see render.yaml), and adds what search engines and link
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
// address Render gives every build (RENDER_EXTERNAL_URL). Without either, the line is removed and no
// sitemap is made, as before. Church details change only on the next deploy.
//
// Run it with: node tools/build-site.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, sep } from 'node:path';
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
// Speed: one stylesheet per page, and file versions so assets can be cached long
// ---------------------------------------------------------------------------
// - Every local file a page links to (scripts, styles, images, fonts) gets ?v=
//   and a short hash of its contents, and so do url(...) references in styles.
//   A changed file gets a new address, so render.yaml can let browsers keep
//   /assets/* for a year without anyone seeing an old copy.
// - Each public page's stylesheets are joined, in order, into one minified file
//   in assets/css/, named by its hash: one request instead of eight.
// Admin pages keep their own stylesheets, and only their /assets/ links get a
// version: the admin's scripts are modules that import each other and /js/
// without one, and a second address for the same module would load it twice.
// That is also why /js/ and /css/ keep a one-day cache (the admin is no-store).

const versions = new Map();
/** A short hash of a dist file's contents, or '' when there is no such file. */
function versionOf(file) {
  if (!versions.has(file)) versions.set(file, existsSync(file) && statSync(file).isFile() ? hash(readFileSync(file)) : '');
  return versions.get(file);
}
function hash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 10);
}
const isLocal = (ref) => !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);

/** The address of a local reference from a file in fromDir, as a path from the site root, with ?v=. */
function versioned(ref, fromDir, absolute) {
  if (!isLocal(ref) || ref.includes('?')) return ref;
  const file = ref.startsWith('/') ? join(out, ref) : join(fromDir, ref);
  const version = versionOf(file);
  if (!version) return ref;
  const path = absolute ? `/${relative(out, file).split(sep).join('/')}` : ref;
  return `${path}?v=${version}`;
}

/** Comments and extra spaces out. Only spaces next to { } ; , > go, so selectors such as "a :hover" keep their meaning. */
function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

/** All files with this extension under a dist folder. */
function filesIn(dir, ext) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(path, ext);
    return entry.name.endsWith(ext) ? [path] : [];
  });
}

// url(...) in every stylesheet: from the site root, with a version. Done first,
// so the joined files and the stylesheet versions include it.
filesIn(out, '.css').forEach((file) => {
  const css = readFileSync(file, 'utf8');
  const updated = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    (match, quote, ref) => (isLocal(ref) && !ref.startsWith('data:') ? `url("${versioned(ref, dirname(file), true)}")` : match));
  if (updated !== css) writeFileSync(file, updated);
});

const STYLESHEET = /[ \t]*<link rel="stylesheet" href="([^"]+)">\r?\n?/g;
const publicPages = pages.filter((file) => file.endsWith('.html'));
mkdirSync(join(out, 'assets', 'css'), { recursive: true });
let joined = 0;
publicPages.forEach((file) => {
  const path = join(out, file);
  let html = readFileSync(path, 'utf8');
  const links = [...html.matchAll(STYLESHEET)].filter((match) => isLocal(match[1]));
  if (links.length > 1) {
    const css = minifyCss(links.map((match) => readFileSync(join(out, match[1]), 'utf8')).join('\n'));
    const name = `${hash(css)}.css`;
    writeFileSync(join(out, 'assets', 'css', name), css);
    let first = true;
    html = html.replace(STYLESHEET, (match, href) => {
      if (!isLocal(href)) return match;
      if (!first) return '';
      first = false;
      return match.replace(href, `/assets/css/${name}`);
    });
    joined += 1;
  }
  writeFileSync(path, html);
});

// ?v= on every local src, href and srcset in the public pages, and on the
// /assets/ ones in the admin pages.
[...publicPages.map((file) => join(out, file)), ...filesIn(join(out, 'admin'), '.html')].forEach((path) => {
  const fromDir = dirname(path);
  const adminPage = relative(out, path).startsWith(`admin${sep}`);
  const version = (ref) => (adminPage && !ref.startsWith('/assets/') ? ref : versioned(ref, fromDir, false));
  const html = readFileSync(path, 'utf8')
    .replace(/\b(src|href)="([^"]+)"/g, (match, attr, ref) => (/\.html?$|\/$/.test(ref) ? match : `${attr}="${version(ref)}"`))
    .replace(/\bsrcset="([^"]+)"/g, (match, list) => `srcset="${list.split(',').map((part) => {
      const [ref, ...rest] = part.trim().split(/\s+/);
      return [version(ref), ...rest].join(' ');
    }).join(', ')}"`);
  writeFileSync(path, html);
});

// ---------------------------------------------------------------------------
// Search engines and link previews
// ---------------------------------------------------------------------------
/** The site's address without a trailing slash, or '' when there is none or it is not a bare http(s) address. */
function siteUrl() {
  const raw = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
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
  // The link preview picture from Admin > Settings > Photos, when one is uploaded
  // (its size is not known here, so none is given), otherwise the home photo.
  const uploaded = filled(settings, 'photo_share');
  const share = /^https:\/\/[^\s<>"'`]+$/i.test(uploaded) ? uploaded : '';
  const lines = [
    `<link rel="canonical" href="${escapeXml(url)}">`,
    `<meta property="og:url" content="${escapeXml(url)}">`,
    `<meta property="og:image" content="${escapeXml(share || base + SHARE_IMAGE.path)}">`,
    ...(share ? [] : [
      `<meta property="og:image:width" content="${SHARE_IMAGE.width}">`,
      `<meta property="og:image:height" content="${SHARE_IMAGE.height}">`,
    ]),
    `<meta property="og:image:alt" content="${escapeXml(share ? `${CHURCH_NAME}.` : SHARE_IMAGE.alt)}">`,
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
  + ` Stylesheets joined on ${joined} pages.`
  + (base ? ` Search tags for ${base} on ${seoPages.length} pages, with sitemap.xml.` : ' No site address (SITE_URL or RENDER_EXTERNAL_URL), so no search tags or sitemap.'));
