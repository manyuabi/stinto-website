// Delete files in site/wp-content/uploads that nothing in site/ refers to (HTML, CSS, JS, JSON, XML, SVG).
// Conservative: a file counts as used if its file name appears anywhere. Deleted files stay in git history.
// Usage: node tools/prune-uploads.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const DRY = process.argv.includes('--dry');
const SITE = path.resolve('site');
const list = (cmd) => execSync(cmd, { cwd: SITE }).toString().trim().split('\n').filter(Boolean);
const uploads = list(`find wp-content/uploads -type f ! -path 'wp-content/uploads/opt/*' ! -path 'wp-content/uploads/elementor/*'`);
const texts = list(`find . -type f \\( -name '*.html' -o -name '*.css' -o -name '*.js' -o -name '*.json' -o -name '*.xml' -o -name '*.txt' -o -name '*.svg' -o -name '_headers' -o -name '_redirects' \\)`);
let blob = '';
for (const t of texts) blob += fs.readFileSync(path.join(SITE, t), 'latin1') + '\n';
try { blob += decodeURIComponent(blob.replace(/%(?![0-9A-Fa-f]{2})/g, '%25')); } catch {}
const used = (name) => blob.includes(name) || blob.includes(encodeURI(name));
let n = 0, bytes = 0;
for (const f of uploads) {
  if (used(path.basename(f))) continue;
  n++; bytes += fs.statSync(path.join(SITE, f)).size;
  if (!DRY) fs.rmSync(path.join(SITE, f));
}
console.log(`${n} unused upload(s), ${(bytes / 1048576).toFixed(1)} MB ${DRY ? 'would be deleted' : 'deleted'}`);
