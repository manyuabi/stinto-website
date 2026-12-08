// Phase 3 (speed): right-sized WebP images, GIFs as lazy MP4 videos, WordPress leftovers removed,
// scripts deferred, fonts swapped and preloaded, Vimeo iframes loaded only when visible.
// Needs the preview server on :4321 (images are encoded in headless Chrome) and tools/data/image-widths.json
// from tools/measure-images.mjs (measured before this script first ran). Idempotent.
// Usage: node tools/optimize-speed.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/chrome.mjs';
import { realPages } from './seo-audit.mjs';

const DRY = process.argv.includes('--dry');
const ROOT = path.resolve('.');
const SITE = path.join(ROOT, 'site');
const OPT = 'wp-content/uploads/opt';
const BASE = 'http://localhost:4321/stinto-website/';
const { widths: WIDTHS, aboveFold: ABOVE } = JSON.parse(fs.readFileSync('tools/data/image-widths.json', 'utf8'));
const QUALITY = 0.82;
// Which upload each optimised file stands for (kept so re-runs still know the originals).
const MAP_FILE = 'tools/data/opt-map.json';
const optMap = fs.existsSync(MAP_FILE) ? JSON.parse(fs.readFileSync(MAP_FILE, 'utf8')) : {};
const MAX_UNMEASURED = 1200;

const natCache = new Map();
function natural(file) {
  if (!natCache.has(file)) {
    const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path.join(SITE, file)]).toString();
    natCache.set(file, { w: +out.match(/pixelWidth: (\d+)/)[1], h: +out.match(/pixelHeight: (\d+)/)[1] });
  }
  return natCache.get(file);
}
const relOf = (f) => path.relative(SITE, f).replace(/index\.html$/, '').split(path.sep).join('/');
const prefixOf = (rel) => (rel ? '../' : '');
const fileOf = (url) => decodeURI(url.replace(/^(\.\.\/)+/, '').replace(/^\.\//, '').split(/[?#]/)[0]);
const stem = (file) => path.basename(file).replace(/\.[^.]+$/, '');
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const setAttr = (tag, name, v) => (attr(tag, name) !== undefined
  ? tag.replace(new RegExp(`\\s${name}="[^"]*"`), v === null ? '' : ` ${name}="${v}"`)
  : v === null ? tag : tag.replace(/<(img|video)\b/, `<$1 ${name}="${v}"`));
// A GIF counts as animated when it has more than one frame (graphic control blocks); one-frame GIFs are just images.
const animCache = new Map();
const isAnimated = (f) => {
  if (!animCache.has(f)) animCache.set(f, fs.readFileSync(path.join(SITE, f)).toString('latin1').split('\x21\xF9\x04').length - 1 > 1);
  return animCache.get(f);
};
const isRaster = (f) => /\.(png|jpe?g)$/i.test(f) || (/\.gif$/i.test(f) && fs.existsSync(path.join(SITE, f)) && !isAnimated(f));

// ---- plan the images ------------------------------------------------------------------------------
const webpJobs = new Map(); // out file -> { src, w }
const gifJobs = new Map(); // gif file -> { mp4, poster }

function planImg(tag) {
  const srcFile = fileOf(attr(tag, 'src') || '');
  if (srcFile.startsWith(OPT) || !isRaster(srcFile) || !fs.existsSync(path.join(SITE, srcFile))) return null;
  // Best original: the widest of src and srcset candidates.
  const cands = [srcFile, ...(attr(tag, 'srcset') || '').split(',').map((s) => fileOf(s.trim().split(/\s+/)[0])).filter((f) => f && isRaster(f) && fs.existsSync(path.join(SITE, f)))];
  const original = cands.reduce((a, b) => (natural(b).w > natural(a).w ? b : a));
  const nat = natural(original).w;
  const { d = 0, m = 0 } = WIDTHS[srcFile] || {};
  let ws = d || m ? [m * 2, d, d * 2].filter(Boolean) : [Math.min(nat, MAX_UNMEASURED)];
  ws = [...new Set(ws.map((w) => Math.min(nat, Math.ceil(w / 10) * 10)))].sort((a, b) => a - b);
  ws = ws.filter((w, i) => i === ws.length - 1 || ws[i + 1] / w > 1.15); // drop near-duplicates, keep the larger
  const outs = ws.map((w) => {
    const out = `${OPT}/${stem(original)}-${w}.webp`;
    webpJobs.set(out, { src: original, w });
    return [out, w];
  });
  const sizes = d || m ? `(max-width: 767px) ${m || d}px, ${d || m}px` : null;
  return { outs, sizes, srcFile };
}

function planGif(tag) {
  const gif = fileOf(attr(tag, 'src') || '');
  if (!gif.endsWith('.gif') || !fs.existsSync(path.join(SITE, gif)) || !isAnimated(gif)) return null;
  const s = stem(gif);
  const job = { mp4: `${OPT}/${s}.mp4`, posterPng: `${OPT}/${s}-poster.png`, poster: `${OPT}/${s}-poster.webp` };
  gifJobs.set(gif, job);
  optMap[job.mp4] = gif;
  return job;
}

const pages = realPages().map((f) => ({ f, rel: relOf(f), h: fs.readFileSync(f, 'utf8') }));
for (const p of pages) {
  for (const tag of p.h.match(/<img\b[^>]*>/g) || []) { planImg(tag); planGif(tag); }
  // Videos made on an earlier run: rebuild a missing file from its GIF.
  for (const m of p.h.matchAll(/data-sb-src="([^"]*\.mp4)"/g)) {
    const mp4 = fileOf(m[1]);
    if (optMap[mp4]) planGif(`<img src="${optMap[mp4]}">`);
  }
}

// ---- make the files -------------------------------------------------------------------------------
async function encode() {
  fs.mkdirSync(path.join(SITE, OPT), { recursive: true });
  // GIF -> MP4 + PNG poster (macOS AVFoundation via Swift).
  for (const [gif, j] of gifJobs) {
    if (fs.existsSync(path.join(SITE, j.mp4)) && fs.existsSync(path.join(SITE, j.poster))) continue;
    execFileSync('swift', ['tools/gif2mp4.swift', path.join(SITE, gif), path.join(SITE, j.mp4), path.join(SITE, j.posterPng)], { stdio: 'inherit' });
  }
  for (const j of gifJobs.values()) if (!fs.existsSync(path.join(SITE, j.poster))) webpJobs.set(j.poster, { src: j.posterPng, w: natural(j.posterPng).w });
  const todo = [...webpJobs].filter(([out]) => !fs.existsSync(path.join(SITE, out)));
  const cleanup = () => { for (const j of gifJobs.values()) fs.rmSync(path.join(SITE, j.posterPng), { force: true }); };
  if (!todo.length) return cleanup();
  const chrome = await launch();
  try {
    await chrome.goto(BASE);
    for (const [out, { src, w }] of todo) {
      const b64 = await chrome.eval(`(async () => {
        const blob = await (await fetch(${JSON.stringify(BASE + src.split('/').map(encodeURIComponent).join('/'))})).blob();
        const probe = await createImageBitmap(blob);
        const h = Math.round(probe.height * ${w} / probe.width);
        const bmp = await createImageBitmap(blob, { resizeWidth: ${w}, resizeHeight: h, resizeQuality: 'high' });
        const c = new OffscreenCanvas(${w}, h); c.getContext('2d').drawImage(bmp, 0, 0);
        const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: ${QUALITY} })).arrayBuffer());
        let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
      })()`);
      fs.writeFileSync(path.join(SITE, out), Buffer.from(b64, 'base64'));
    }
  } finally { await chrome.close(); }
  cleanup();
  console.log(`encoded ${todo.length} WebP file(s)`);
}

// ---- rewrite the pages ----------------------------------------------------------------------------
const LAZY_JS = `<script id="sb-lazy">(()=>{const io=new IntersectionObserver((es)=>{for(const e of es){if(!e.isIntersecting)continue;const el=e.target;io.unobserve(el);el.src=el.dataset.sbSrc;el.removeAttribute('data-sb-src');if(el.tagName==='VIDEO'){el.load();el.play&&el.play().catch(()=>{});}}},{rootMargin:'300px'});const go=()=>document.querySelectorAll('[data-sb-src]').forEach((el)=>io.observe(el));document.readyState==='loading'?document.addEventListener('DOMContentLoaded',go):go();})();</script>`;
const PERF_CSS = '<style id="sb-perf">.elementor-widget-image video.sb-gif{display:inline-block;vertical-align:middle;max-width:100%;height:auto;border:none}</style>';
const REMOVE = [
  /<script id="wp-emoji-settings" type="application\/json">[\s\S]*?<\/script>\s*/g,
  /<script type="module">\s*\/\*! This file is auto-generated \*\/[\s\S]*?wp-emoji[\s\S]*?<\/script>\s*/g,
  /<script id="jetpack-stats-js-before">[\s\S]*?<\/script>\s*/g,
  /<script[^>]*src="[^"]*stats\.wp\.com[^"]*"[^>]*><\/script>\s*/g,
  /<script[^>]*id="popupaoc-public-js-js"[^>]*><\/script>\s*/g,
  /<link rel='stylesheet' id='popupaoc-public-style-css'[^>]*>\s*/g,
  /<script[^>]*id="wpr-particles-js"[^>]*><\/script>\s*/g,
  /<script[^>]*id="wpr-jarallax-js"[^>]*><\/script>\s*/g,
  /<script[^>]*id="wpr-parallax-hover-js"[^>]*><\/script>\s*/g,
  /<script[^>]*src="https:\/\/player\.vimeo\.com\/api\/player\.js"[^>]*><\/script>\s*/g,
  /<link rel='stylesheet' id='font-awesome-css'[^>]*>\s*/g, // Font Awesome 4: unused (FA5 stays for menu arrows)
  /<link rel='stylesheet' id='jetpack-block-paypal-payment-buttons-css'[^>]*>\s*/g, // no PayPal blocks on the site
  /<style id="jetpack-stats-inline-css">[\s\S]*?<\/style>\s*/g,
  /<style id="wp-emoji-styles-inline-css">[\s\S]*?<\/style>\s*/g,
];
const gifIds = new Set();

function rewrite({ h, rel }) {
  const pre = prefixOf(rel);
  const above = new Set(ABOVE[rel] || []);
  let hero = null; // largest above-the-fold image (not the logo) gets fetchpriority=high
  for (const f of above) if (!/Wordmark/.test(f) && (!hero || (WIDTHS[f]?.d || 0) > (WIDTHS[hero]?.d || 0))) hero = f;

  h = h.replace(/(\sloading="lazy")+/g, ' loading="lazy"');

  // Images.
  h = h.replace(/<img\b[^>]*>/g, (tag) => {
    const gif = planGif(tag);
    if (gif) {
      const alt = attr(tag, 'alt') || '';
      let v = `<video class="${(attr(tag, 'class') || '').trim()} sb-gif" width="${attr(tag, 'width') || ''}" height="${attr(tag, 'height') || ''}" poster="${pre}${gif.poster}" data-sb-src="${pre}${gif.mp4}" muted loop playsinline autoplay preload="none" aria-label="${alt}" role="img"></video>`;
      v = v.replace(/ (width|height)=""/g, '');
      return v;
    }
    const plan = planImg(tag);
    let t = tag;
    if (plan) {
      const [srcOut] = plan.outs.length > 1 ? plan.outs.find(([, w]) => w >= (WIDTHS[plan.srcFile]?.d || 0)) || plan.outs.at(-1) : plan.outs[0];
      t = setAttr(t, 'src', pre + srcOut);
      optMap[srcOut] = plan.srcFile;
      if (plan.outs.length > 1) {
        t = setAttr(t, 'srcset', plan.outs.map(([o, w]) => `${pre}${o} ${w}w`).join(', '));
        t = setAttr(t, 'sizes', plan.sizes);
      } else { t = setAttr(t, 'srcset', null); t = setAttr(t, 'sizes', null); }
    }
    t = t.replace(/\sfetchpriority="[^"]*"/g, '');
    // Original upload behind this <img> (already-optimised ones are matched back by file stem).
    let file = plan ? plan.srcFile : fileOf(attr(tag, 'src') || '');
    if (file.startsWith(OPT)) file = optMap[file] || file;
    if (above.has(file)) {
      t = setAttr(t, 'loading', null);
      if (file === hero) t = setAttr(t, 'fetchpriority', 'high');
    } else if (!/\sloading=/.test(t) && !/data-sb-src/.test(t)) {
      t = t.replace(/<img\b/, '<img loading="lazy"');
    }
    return t;
  });
  // Widget ids of the GIF videos, for the CSS rewrite below.
  for (const m of h.matchAll(/<video class="[^"]*sb-gif"/g)) {
    const id = [...h.slice(0, m.index).matchAll(/data-id="([0-9a-f]+)"/g)].pop()?.[1];
    if (id) gifIds.add(id);
  }

  // Scripts, styles, fonts.
  for (const re of REMOVE) h = h.replace(re, '');
  h = h.replace(/<script\b(?![^>]*(?:\bdefer\b|\basync\b|\btype=))([^>]*\bsrc="[^"]*")/g, '<script defer$1');
  h = h.replace(/font-display:\s*auto/g, 'font-display: swap');
  if (!h.includes('rel="preload" as="font"')) {
    const pl = ['Regular', 'Thin'].map((w) => `<link rel="preload" as="font" type="font/ttf" href="${pre}wp-content/uploads/CircularXXTT-${w}.ttf" crossorigin>`).join('');
    h = h.replace(/<head\b[^>]*>/, (m) => m + pl);
  }

  // Vimeo iframes: load when visible.
  h = h.replace(/<iframe\b([^>]*?)\ssrc="(https:\/\/player\.vimeo\.com\/[^"]*)"/g, '<iframe$1 data-sb-src="$2"');

  // Gif video CSS + lazy loader.
  if (/data-sb-src/.test(h) && !h.includes('id="sb-lazy"')) h = h.replace('</body>', `${LAZY_JS}\n</body>`);
  if (h.includes('sb-gif') && !h.includes('id="sb-perf"')) h = h.replace('</head>', `${PERF_CSS}\n</head>`);
  return h;
}

// Copy every "…elementor-element-ID img" rule to "…elementor-element-ID video.sb-gif" (in place, so @media context is kept).
function cssForVideos(css) {
  return css.replace(/([^{}]+)\{/g, (all, sel) => {
    if (sel.includes('video.sb-gif') || sel.trim().startsWith('@')) return all;
    const parts = sel.split(',');
    const extra = parts.filter((p) => [...gifIds].some((id) => new RegExp(`elementor-element-${id} img\\b`).test(p))).map((p) => p.replace(/ img\b/, ' video.sb-gif'));
    return extra.length ? `${parts.concat(extra).join(',')}{` : all;
  });
}

await (DRY ? Promise.resolve() : encode());
let changed = 0;
for (const p of pages) {
  const out = rewrite(p);
  p.out = out;
}
for (const p of pages) {
  let out = p.out.replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/g, (_, a, css, c) => a + cssForVideos(css) + c);
  if (out !== p.h) { changed++; if (!DRY) fs.writeFileSync(p.f, out); }
}
if (!DRY) fs.writeFileSync(MAP_FILE, JSON.stringify(Object.fromEntries(Object.entries(optMap).sort()), null, 1));
const cssFiles = fs.readdirSync(path.join(SITE, 'wp-content/uploads/elementor/css')).filter((f) => f.endsWith('.css'));
let cssChanged = 0;
for (const f of cssFiles) {
  const full = path.join(SITE, 'wp-content/uploads/elementor/css', f);
  const css = fs.readFileSync(full, 'utf8');
  const out = cssForVideos(css);
  if (out !== css) { cssChanged++; if (!DRY) fs.writeFileSync(full, out); }
}
console.log(`${changed} page(s), ${cssChanged} stylesheet(s) ${DRY ? 'would change' : 'changed'}; ${webpJobs.size} WebP and ${gifJobs.size} video file(s) planned`);
