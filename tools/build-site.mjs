// tools/build-site.mjs: copies the files visitors may see into dist/, which
// Netlify publishes (see netlify.toml).
//
// Only these are copied, the same list the old Node server served: the public
// pages (*.html at the top level), robots.txt, and the css, js, assets and admin
// folders. Everything else in the repository (supabase/, docs, tools, dotfiles)
// stays out of the published site.
//
// Run it with: node tools/build-site.mjs
import { cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const FOLDERS = ['css', 'js', 'assets', 'admin'];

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

console.log(`dist/ is ready: ${pages.length} pages and the ${FOLDERS.join(', ')} folders.`);
