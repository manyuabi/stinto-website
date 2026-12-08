# SEO Phase 3: speed

## PageSpeed Insights, mobile (staging)

| Page | Before: score | Before: LCP | Before: FCP | Before: TBT | Before: CLS | After: score | After: LCP |
|---|---|---|---|---|---|---|---|
| Home | 63 | 11.6 s | 2.1 s | 200 ms | 0.015 | 72 | 6.2 s |
| Pricing | 77 | 6.2 s | 1.8 s | 10 ms | 0.02 | 99 | 1.7 s |
| Lead capture | 75 | 6.6 s | 2.0 s | 10 ms | 0.016 | 99 | 1.7 s |

The "before" figures were measured on 2026-12-08, on commit 25e0845. The "after" figures were measured on 2026-12-08, on commit 090cc76.

What still holds the homepage back: about 37 render-blocking stylesheets (1.3 s of estimated savings). The LCP element is the green hero heading, and it waits for all of them.

GitHub Pages caches every file for only 10 minutes, and that can't be changed there. Longer caching comes with Cloudflare at go-live (`site/_headers`).

## What changed

- **Images:**
  - Every content image is now WebP, sized to how wide it displays on desktop and on phones (at 2× for sharp screens).
  - Each page's main image loads first. Everything below the fold loads lazily.
  - Example: the homepage had about 9.5 MB of images and now has about 0.35 MB.
- **Animated GIFs:**
  - The 5 animated GIFs are now MP4 videos (0.3–0.6 MB instead of 0.8–5.2 MB).
  - Each one loads only when it scrolls into view. Its first frame shows as the poster until then.
  - One-frame GIFs became WebP images.
- **Scripts and styles:**
  - Every script is deferred, jQuery included.
  - Removed WordPress leftovers: the emoji loader, Jetpack stats, Jetpack PayPal styles, the popup plugin, the unused parallax and particle effect libraries, the Vimeo API script and Font Awesome 4.
  - Font Awesome 5 stays because the mobile menu arrows use it.
- **Fonts:** `font-display: swap`, so text shows straight away. The Regular and Thin weights are preloaded.
- **Vimeo:** videos load only when they're visible. The hidden copy of the homepage hero video (desktop vs phone) no longer downloads.
- **Repository:** removed 247 uploads that nothing references (72 MB). They stay in git history.

## How to re-run

1. `node tools/measure-images.mjs`: measures how wide images display. It needs the preview server, and must run on pages that haven't been optimised yet.
2. `node tools/optimize-speed.mjs`: does the WebP, video, script, font and Vimeo changes. It's idempotent.
3. `node tools/prune-uploads.mjs --dry`: lists uploads that nothing references any more.
