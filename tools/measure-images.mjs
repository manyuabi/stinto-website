// Measure how wide every <img> renders on each page (desktop 1440px and phone 390px) in headless Chrome.
// Writes tools/data/image-widths.json: { widths: { file: { d: desktopPx, m: phonePx } }, aboveFold: { page: [files] } }.
// Needs the preview server on :4321.
// Usage: node tools/measure-images.mjs
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib/chrome.mjs';
import { realPages } from './seo-audit.mjs';

const BASE = 'http://localhost:4321/stinto-website/';
const SITE = path.resolve('site');
const out = {}; const aboveFold = {};
const chrome = await launch();
try {
  for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
    await chrome.viewport(w, h, 1, mobile);
    for (const f of realPages()) {
      const rel = path.relative(SITE, f).replace(/index\.html$/, '');
      await chrome.goto(BASE + rel);
      const widths = await chrome.eval(`(() => {
        const r = {};
        for (const img of document.querySelectorAll('img')) {
          const u = new URL(img.getAttribute('src') || '', location.href).pathname.replace('/stinto-website/', '');
          const b = img.getBoundingClientRect(); const k = decodeURI(u);
          r[k] = r[k] || { w: 0, top: false };
          r[k].w = Math.max(r[k].w, Math.round(b.width));
          if (b.width > 0 && b.top < innerHeight && b.bottom > 0) r[k].top = true;
        }
        return r;
      })()`);
      const key = mobile ? 'm' : 'd';
      for (const [k, v] of Object.entries(widths)) {
        out[k] = out[k] || { d: 0, m: 0 };
        out[k][key] = Math.max(out[k][key], v.w);
        if (v.top) (aboveFold[rel] = aboveFold[rel] || new Set()).add(k);
      }
    }
    console.log(`measured at ${w}px`);
  }
} finally { await chrome.close(); }
fs.mkdirSync('tools/data', { recursive: true });
fs.writeFileSync('tools/data/image-widths.json', JSON.stringify({ widths: Object.fromEntries(Object.entries(out).sort()), aboveFold: Object.fromEntries(Object.entries(aboveFold).map(([p, v]) => [p, [...v].sort()])) }, null, 1));
console.log(`${Object.keys(out).length} images measured`);
