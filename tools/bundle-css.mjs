// Combine each page's render-blocking stylesheets into one file (same order, same cascade).
// Takes the stretch of <head> from the first to the last stylesheet <link>, as long as it holds only stylesheets and
// inline <style> blocks, and replaces it with one <link> to assets/css/b-<hash>.css. url() paths are rewritten.
// The original markup is kept in tools/data/css-bundles.json, so re-runs rebuild bundles from the current source files.
// Usage: node tools/bundle-css.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { realPages } from './seo-audit.mjs';

const DRY = process.argv.includes('--dry');
const SITE = path.resolve('site');
const OUT_DIR = 'assets/css';
const MANIFEST = 'tools/data/css-bundles.json';
const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};
const posix = path.posix;

// Rewrite relative url(...) in CSS that lived in `fromDir` (site-relative) so it works from OUT_DIR.
function rebase(css, fromDir) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, q, u) => {
    if (/^(data:|https?:|\/\/|\/|#)/.test(u)) return all;
    const [p, rest = ''] = u.split(/(?=[?#])/);
    const target = posix.normalize(posix.join(fromDir, p));
    return `url(${q}${posix.relative(OUT_DIR, target)}${rest}${q})`;
  });
}

// The stylesheet items of a segment, in order: { key, css } for local CSS, { html } for external links.
function items(segment, pageDir) {
  const out = [];
  for (const m of segment.matchAll(/<link\b[^>]*rel=['"]stylesheet['"][^>]*>|<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    if (m[0].startsWith('<link')) {
      const href = (m[0].match(/href=['"]([^'"]+)['"]/) || [])[1];
      if (/^(https?:)?\/\//.test(href)) { out.push({ html: m[0] }); continue; }
      const media = (m[0].match(/media=['"]([^'"]+)['"]/) || [])[1] || 'all';
      const file = posix.normalize(posix.join(pageDir, href.split(/[?#]/)[0]));
      const full = path.join(SITE, file);
      if (!fs.existsSync(full)) throw new Error(`missing stylesheet ${file}`);
      let css = rebase(fs.readFileSync(full, 'utf8').replace(/@charset\s+"[^"]*";/gi, ''), posix.dirname(file));
      if (/@import/.test(css)) throw new Error(`@import in ${file}`);
      if (media !== 'all') css = `@media ${media}{\n${css}\n}`;
      out.push({ key: `${file} ${media}`, css: `/* ${file} */\n${css}` });
    } else {
      const css = `/* inline */\n${rebase(m[1], pageDir)}`;
      out.push({ key: `inline ${crypto.createHash('sha1').update(css).digest('hex')}`, css });
    }
  }
  return out;
}

// Pass 1: find each page's stylesheet stretch (or the one recorded when it was first bundled).
const pages = [];
for (const f of realPages()) {
  const rel = path.relative(SITE, f).replace(/index\.html$/, '').split(path.sep).join('/');
  const pageDir = rel.replace(/\/$/, '') || '.';
  const html = fs.readFileSync(f, 'utf8');
  let segment;
  if (html.includes('<!--sb-css-->')) {
    segment = manifest[rel];
    if (!segment) throw new Error(`${rel}: bundled but not in ${MANIFEST}`);
  } else {
    const head = html.slice(0, html.indexOf('</head>'));
    const links = [...head.matchAll(/<link\b[^>]*rel=['"]stylesheet['"][^>]*>/g)];
    if (links.length < 2) continue;
    segment = head.slice(links[0].index, links.at(-1).index + links.at(-1)[0].length);
    // Only stylesheets, inline styles, deferred external scripts, JSON-LD and meta/link tags may sit in between.
    // Deferred scripts run after parsing, so putting the CSS ahead of them changes nothing; they stay, after the CSS.
    const KEEP = /<script\b(?=[^>]*(?:\bdefer\b|type="module"))(?=[^>]*\bsrc=)[^>]*><\/script>|<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>|<meta\b[^>]*>|<link\b(?![^>]*rel=['"]stylesheet['"])[^>]*>|<title>[^<]*<\/title>|<!--[\s\S]*?-->/g;
    const rest = segment.replace(KEEP, '').replace(/<link\b[^>]*rel=['"]stylesheet['"][^>]*>|<style\b[^>]*>[\s\S]*?<\/style>|\s+/g, '');
    if (rest) throw new Error(`${rel}: unexpected markup between stylesheets: ${rest.slice(0, 80)}`);
    manifest[rel] = segment;
  }
  pages.push({ f, rel, html, segment, items: items(segment, pageDir) });
}

// Pass 2: CSS used on every page goes into shared files (cached across pages); the rest into small page files.
// A new file starts wherever the sequence switches between shared and page-only CSS, or at an external stylesheet,
// so the order (and the cascade) stays exactly as it was.
const usage = new Map();
for (const p of pages) for (const k of new Set(p.items.map((i) => i.key).filter(Boolean))) usage.set(k, (usage.get(k) || 0) + 1);
const shared = (k) => usage.get(k) === pages.length;

const written = new Set();
let changed = 0;
for (const p of pages) {
  const chunks = [];
  for (const it of p.items) {
    const last = chunks.at(-1);
    if (it.html) chunks.push({ html: it.html });
    else if (last && !last.html && last.shared === shared(it.key)) last.css.push(it.css);
    else chunks.push({ shared: shared(it.key), css: [it.css] });
  }
  const links = chunks.map((c, i) => {
    if (c.html) return c.html;
    const css = c.css.join('\n');
    const name = `b-${crypto.createHash('sha1').update(css).digest('hex').slice(0, 10)}.css`;
    if (!written.has(name)) { written.add(name); if (!DRY) { fs.mkdirSync(path.join(SITE, OUT_DIR), { recursive: true }); fs.writeFileSync(path.join(SITE, OUT_DIR, name), css); } }
    return `<link rel="stylesheet" id="sb-css-${i + 1}" href="${p.rel ? '../' : ''}${OUT_DIR}/${name}" media="all">`;
  }).join('');
  const block = `<!--sb-css-->${links}<!--/sb-css-->`;
  const kept = (p.segment.match(/<script\b[\s\S]*?<\/script>|<meta\b[^>]*>|<link\b(?![^>]*rel=['"]stylesheet['"])[^>]*>|<title>[^<]*<\/title>/g) || []).join('\n');
  const h = p.html.includes('<!--sb-css-->') ? p.html.replace(/<!--sb-css-->[\s\S]*?<!--\/sb-css-->/, block) : p.html.replace(p.segment, block + kept);
  if (h !== p.html) { changed++; if (!DRY) fs.writeFileSync(p.f, h); }
}
// Remove bundles no page uses any more.
if (!DRY && fs.existsSync(path.join(SITE, OUT_DIR))) {
  for (const b of fs.readdirSync(path.join(SITE, OUT_DIR))) if (/^b-[0-9a-f]{10}\.css$/.test(b) && !written.has(b)) fs.rmSync(path.join(SITE, OUT_DIR, b));
}
if (!DRY) fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));
console.log(`${changed} page(s) ${DRY ? 'would change' : 'changed'}; ${written.size} CSS file(s); ${(pages.reduce((n, p) => n + (p.html.match(/<!--sb-css-->[\s\S]*?<!--\/sb-css-->/)?.[0].match(/<link/g) || []).length, 0) / pages.length).toFixed(1)} stylesheet(s) per page before this run`);
