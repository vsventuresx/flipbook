#!/usr/bin/env node
// Builds the static site into dist/.
//
//  clients.json  ->  dist/index.html            (the catalogue)
//                    dist/<slug>/index.html     (one flipbook per client)
//                    dist/<slug>/pages/*.webp   (pre-rendered pages)
//
// Each PDF is rendered once to page images so the flipbook opens fast on
// phones, and spreads (two pages exported side by side) are split into
// single 8.5x11 pages automatically. Renders are cached in .cache/ by file
// hash, so rebuilding is quick until a PDF changes.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(ROOT, '.cache');
const SRC = path.join(ROOT, 'src');
const PDFJS = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));

const PAGE_HEIGHT = 1600;       // px height of each rendered page (retina-friendly)
const THUMB_HEIGHT = 640;       // px height of the catalogue cover
const WEBP_QUALITY = 82;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // Cloudflare Pages per-file limit
const SURFACES = ['walnut', 'oak', 'marble', 'slate', 'concrete', 'linen'];

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'clients.json'), 'utf8'));
const site = config.site ?? {};
const clients = (config.clients ?? []).filter((c) => c.published !== false);

const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const fill = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? vars[k] : ''));

// Append ?v=<content hash> to CSS/JS links so the week-long asset cache
// never serves a stale stylesheet or script after a deploy.
const assetHashes = new Map();
const bust = (html) =>
  html.replace(/((?:\.\.\/)?(assets\/(?:css|js|vendor)\/[\w.-]+\.(?:css|js)))"/g, (m, ref, rel) => {
    if (!assetHashes.has(rel)) {
      const file = path.join(DIST, rel);
      assetHashes.set(rel, fs.existsSync(file) ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 8) : '');
    }
    const h = assetHashes.get(rel);
    return h ? `${ref}?v=${h}"` : m;
  });
const log = (...a) => console.log('[build]', ...a);

function validate(c) {
  if (!c.slug || !/^[a-z0-9][a-z0-9-]*$/.test(c.slug)) throw new Error(`Client "${c.client}": slug must be lowercase letters, numbers and dashes`);
  if (!c.pdf) throw new Error(`Client "${c.slug}": missing "pdf"`);
  if (!fs.existsSync(path.join(ROOT, c.pdf))) throw new Error(`Client "${c.slug}": PDF not found at ${c.pdf}`);
  if (c.surface && !SURFACES.includes(c.surface) && !c.surface.includes('/'))
    throw new Error(`Client "${c.slug}": unknown surface "${c.surface}" (use one of ${SURFACES.join(', ')} or a path to an image)`);
}

// Render every page of a PDF to WebP, splitting spreads. Returns page list.
async function renderPdf(c) {
  const pdfPath = path.join(ROOT, c.pdf);
  const buf = await fsp.readFile(pdfPath);
  const hash = crypto.createHash('sha1').update(buf).update(JSON.stringify({ PAGE_HEIGHT, WEBP_QUALITY, s: c.spreads ?? 'auto', cs: c.coverSpread ?? 'auto', v: 3 })).digest('hex').slice(0, 12);
  const cacheDir = path.join(CACHE, c.slug, hash);
  const manifestPath = path.join(cacheDir, 'manifest.json');

  if (fs.existsSync(manifestPath)) {
    log(`${c.slug}: using cached render`);
    return { cacheDir, ...JSON.parse(await fsp.readFile(manifestPath, 'utf8')) };
  }

  await fsp.rm(path.join(CACHE, c.slug), { recursive: true, force: true });
  await fsp.mkdir(cacheDir, { recursive: true });
  log(`${c.slug}: rendering ${c.pdf}`);

  const task = getDocument({
    data: new Uint8Array(buf),
    verbosity: 0,
    standardFontDataUrl: pathToFileURL(path.join(PDFJS, 'standard_fonts') + '/').href,
    cMapUrl: pathToFileURL(path.join(PDFJS, 'cmaps') + '/').href,
    cMapPacked: true,
    // decoders for JPEG 2000 / JBIG2 images and colour profiles (InDesign exports use them)
    wasmUrl: pathToFileURL(path.join(PDFJS, 'wasm') + '/').href,
    iccUrl: pathToFileURL(path.join(PDFJS, 'iccs') + '/').href,
  });
  const doc = await task.promise;

  // The narrowest page tells us what a single page looks like.
  const sizes = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
    sizes.push({ w: vp.width, h: vp.height });
  }
  const singleRatio = Math.min(...sizes.map((s) => s.w / s.h));
  // Every page twice as wide as tall: the whole PDF was exported as spreads.
  const allSpreads = singleRatio > 1.4;
  // When the first page is a spread too, it is usually the outside of the
  // cover: back cover on the left, front cover on the right.
  const coverSpread = c.coverSpread ?? (c.spreads !== false && allSpreads);
  let backCover = null;

  const pages = [];
  let index = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const ratio = base.width / base.height;
    const isSpread = c.spreads === false ? false : c.spreads === true ? ratio > 1 : ratio > singleRatio * 1.6 || allSpreads;
    const viewport = page.getViewport({ scale: PAGE_HEIGHT / base.height });
    const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;

    const parts = isSpread ? [0, 1] : [null];
    for (const half of parts) {
      if (n === 1 && coverSpread && isSpread && half === 0) {
        // hold the back cover until the end of the book
        const w0 = Math.floor(canvas.width / 2);
        backCover = createCanvas(w0, canvas.height);
        backCover.getContext('2d').drawImage(canvas, 0, 0, w0, canvas.height, 0, 0, w0, canvas.height);
        continue;
      }
      const w = half === null ? canvas.width : Math.floor(canvas.width / 2);
      const out = createCanvas(w, canvas.height);
      out.getContext('2d').drawImage(canvas, half === 1 ? canvas.width - w : 0, 0, w, canvas.height, 0, 0, w, canvas.height);
      const file = `${String(++index).padStart(3, '0')}.webp`;
      await fsp.writeFile(path.join(cacheDir, file), await out.encode('webp', WEBP_QUALITY));
      pages.push({ file, w, h: canvas.height });
      if (index === 1) {
        const tw = Math.round((w / canvas.height) * THUMB_HEIGHT);
        const thumb = createCanvas(tw, THUMB_HEIGHT);
        thumb.getContext('2d').drawImage(out, 0, 0, tw, THUMB_HEIGHT);
        await fsp.writeFile(path.join(cacheDir, 'cover.webp'), await thumb.encode('webp', 85));
        await fsp.writeFile(path.join(cacheDir, 'cover.jpg'), await thumb.encode('jpeg', 85));
      }
    }
    page.cleanup();
    if (process.stdout.isTTY) process.stdout.write(`\r[build] ${c.slug}: page ${n}/${doc.numPages}`);
  }
  if (backCover) {
    const file = `${String(++index).padStart(3, '0')}.webp`;
    await fsp.writeFile(path.join(cacheDir, file), await backCover.encode('webp', WEBP_QUALITY));
    pages.push({ file, w: backCover.width, h: backCover.height });
  }
  if (process.stdout.isTTY) process.stdout.write('\n');
  log(`${c.slug}: ${doc.numPages} PDF pages -> ${pages.length} book pages`);
  await task.destroy();

  // Most common page size is the book's page size.
  const first = pages[0];
  const manifest = { pages, pageWidth: first.w, pageHeight: first.h };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest));
  return { cacheDir, ...manifest };
}

function surfaceUrl(surface, depth) {
  if (!surface) surface = 'walnut';
  if (surface.includes('/')) return (surface.startsWith('http') ? '' : depth) + surface.replace(/^\//, '');
  return `${depth}assets/surfaces/${surface}.jpg`;
}

async function main() {
  const t0 = Date.now();
  clients.forEach(validate);
  const slugs = new Set();
  for (const c of clients) {
    if (slugs.has(c.slug)) throw new Error(`Duplicate slug "${c.slug}"`);
    slugs.add(c.slug);
  }

  await fsp.rm(DIST, { recursive: true, force: true });
  await fsp.mkdir(DIST, { recursive: true });

  // Static assets
  await fsp.cp(path.join(ROOT, 'assets'), path.join(DIST, 'assets'), { recursive: true });
  await fsp.mkdir(path.join(DIST, 'assets/vendor'), { recursive: true });
  await fsp.copyFile(
    fileURLToPath(import.meta.resolve('page-flip/dist/js/page-flip.browser.js')),
    path.join(DIST, 'assets/vendor/page-flip.browser.js'),
  );
  for (const f of ['_headers', 'robots.txt']) {
    if (fs.existsSync(path.join(SRC, f))) await fsp.copyFile(path.join(SRC, f), path.join(DIST, f));
  }

  const viewerTpl = await fsp.readFile(path.join(SRC, 'viewer.html'), 'utf8');
  const catalogueTpl = await fsp.readFile(path.join(SRC, 'index.html'), 'utf8');
  const logoSvg = (await fsp.readFile(path.join(SRC, 'logo.svg'), 'utf8')).trim();
  const robots = site.noindex === false ? 'index,follow' : 'noindex,nofollow';
  const cards = [];

  for (const c of clients) {
    const r = await renderPdf(c);
    const outDir = path.join(DIST, c.slug);
    await fsp.mkdir(path.join(outDir, 'pages'), { recursive: true });
    for (const p of r.pages) await fsp.copyFile(path.join(r.cacheDir, p.file), path.join(outDir, 'pages', p.file));
    await fsp.copyFile(path.join(r.cacheDir, 'cover.webp'), path.join(outDir, 'cover.webp'));
    await fsp.copyFile(path.join(r.cacheDir, 'cover.jpg'), path.join(outDir, 'cover.jpg'));

    let download = '';
    if (c.download !== false) {
      const size = (await fsp.stat(path.join(ROOT, c.pdf))).size;
      if (size <= MAX_DOWNLOAD_BYTES) {
        download = `${c.slug}.pdf`;
        await fsp.copyFile(path.join(ROOT, c.pdf), path.join(outDir, download));
      } else {
        log(`${c.slug}: PDF is ${(size / 1048576).toFixed(1)} MB, over the 25 MB hosting limit, so the download button is hidden`);
      }
    }

    const surface = c.surface ?? 'walnut';
    const data = {
      slug: c.slug,
      client: c.client,
      title: c.title,
      accent: c.accent ?? '#c8a46a',
      surface,
      surfaces: c.surfaces ?? SURFACES,
      pageWidth: r.pageWidth,
      pageHeight: r.pageHeight,
      pages: r.pages.map((p) => `pages/${p.file}`),
      download,
      hardCover: c.hardCover !== false,
    };
    const fullTitle = `${c.client} · ${c.title}`;
    await fsp.writeFile(
      path.join(outDir, 'index.html'),
      bust(fill(viewerTpl, {
        title: esc(fullTitle),
        client: esc(c.client),
        reportTitle: esc(c.title),
        description: esc(c.description ?? `${c.title} by ${c.client}, presented by ${site.name ?? 'Versus'}.`),
        siteName: esc(site.name ?? 'Versus'),
        robots,
        accent: esc(data.accent),
        surfaceUrl: esc(surfaceUrl(surface, '../')),
        ogImage: site.url ? esc(`${site.url.replace(/\/$/, '')}/${c.slug}/cover.jpg`) : 'cover.jpg',
        data: JSON.stringify(data).replace(/</g, '\\u003c'),
      })),
    );

    cards.push(`
      <li class="card" style="--accent:${esc(data.accent)}">
        <a href="${esc(c.slug)}/" class="card-link">
          <div class="card-stage" style="background-image:url('${esc(surfaceUrl(surface, ''))}')">
            <div class="card-light"></div>
            <img class="card-cover${r.pageWidth > r.pageHeight ? ' is-wide' : ''}" src="${esc(c.slug)}/cover.webp" width="${Math.round((r.pageWidth / r.pageHeight) * THUMB_HEIGHT)}" height="${THUMB_HEIGHT}" alt="Cover of ${esc(c.client)} ${esc(c.title)}" loading="lazy" decoding="async">
          </div>
          <div class="card-meta">
            <p class="card-client">${esc(c.client)}</p>
            <h2 class="card-title">${esc(c.title)}</h2>
            <p class="card-detail">${r.pages.length} pages${c.year ? ` · ${esc(c.year)}` : ''}</p>
          </div>
        </a>
      </li>`);
    log(`${c.slug}: ${r.pages.length} pages -> dist/${c.slug}/`);
  }

  await fsp.writeFile(
    path.join(DIST, 'index.html'),
    bust(fill(catalogueTpl, {
      siteName: esc(site.name ?? 'Versus'),
      logo: logoSvg,
      heading: esc(site.heading ?? 'Annual reports, beautifully presented.'),
      intro: esc(site.intro ?? ''),
      robots,
      count: String(clients.length),
      cards: cards.join('\n') || '<li class="empty">No reports yet. Add one to clients.json.</li>',
      year: String(new Date().getFullYear()),
    })),
  );

  log(`done: ${clients.length} flipbook(s) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error('\n[build] failed:', err.stack || err.message);
  process.exit(1);
});
