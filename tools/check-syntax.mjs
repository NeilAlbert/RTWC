// tools/check-syntax.mjs: checks that every JavaScript file the website serves
// parses, so a typo cannot reach the live site. Plain scripts are checked as scripts
// and files with import/export as modules. Exits with 1 on the first problem.
//
// Run it with: node tools/check-syntax.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const FOLDERS = ['js', 'admin/js', 'tools'];

function walk(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(m?js)$/.test(name) ? [path] : [];
  });
}

const scratch = mkdtempSync(join(tmpdir(), 'rtwc-syntax-'));
let checked = 0;
try {
  for (const file of FOLDERS.flatMap((folder) => walk(join(root, folder)))) {
    const isModule = file.endsWith('.mjs') || /^\s*(import|export)\s/m.test(readFileSync(file, 'utf8'));
    // node --check treats a .js file as a script, so modules are checked through a .mjs copy.
    const target = isModule && !file.endsWith('.mjs') ? join(scratch, `${checked}.mjs`) : file;
    if (target !== file) copyFileSync(file, target);
    try {
      execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
    } catch (error) {
      console.error(`Syntax error in ${relative(root, file)}:\n${String(error.stderr)}`);
      process.exit(1);
    }
    checked += 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`All ${checked} JavaScript files parse.`);
