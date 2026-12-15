/* Versus flipbook viewer.
 * Reads window.FLIPBOOK (written by the build) and lays the report on the table.
 */
(function () {
  'use strict';

  const data = window.FLIPBOOK;
  const stage = document.getElementById('stage');
  const table = document.getElementById('table');
  const loading = document.getElementById('loading');
  const pageinfo = document.getElementById('pageinfo');
  const prevBtn = document.getElementById('prev');
  const nextBtn = document.getElementById('next');
  const fsBtn = document.getElementById('fullscreen');
  const dlBtn = document.getElementById('download');
  const surfacesEl = document.getElementById('surfaces');

  const ratio = data.pageWidth / data.pageHeight;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // With the cover shown alone, an even page count puts the back cover alone on
  // the left. Pad odd counts with a blank page before the back cover.
  const sources = data.pages.slice();
  if (sources.length > 2 && sources.length % 2 === 1) sources.splice(sources.length - 1, 0, null);
  const total = sources.length;
  const realTotal = data.pages.length;

  let flip = null;
  let wrap = null;
  let shadow = null;
  let orientation = null;
  let current = startPage();

  /* ---------------- helpers ---------------- */

  function startPage() {
    const m = location.hash.match(/page=(\d+)/);
    if (!m) return 0;
    const n = Math.min(Math.max(parseInt(m[1], 10) - 1, 0), realTotal - 1);
    // map real page number to padded index
    return sources.length !== realTotal && n === realTotal - 1 ? total - 1 : n;
  }

  // Real (printed) page number for a padded index, or null for the blank.
  function realNumber(i) {
    if (sources[i] === null) return null;
    return sources.length !== realTotal && i === total - 1 ? realTotal : i + 1;
  }

  function stageBox() {
    const cs = getComputedStyle(stage);
    return {
      w: stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      h: stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
    };
  }

  // Two pages side by side only when the screen is wide enough for them to be
  // a comfortable size; otherwise one large page at a time.
  function pickOrientation(box) {
    const landscapePageH = Math.min(box.h, box.w / (2 * ratio));
    const portraitPageH = Math.min(box.h, box.w / ratio);
    return box.w >= 640 && landscapePageH >= portraitPageH * 0.78 ? 'landscape' : 'portrait';
  }

  function bookWidth(box, orient) {
    const pages = orient === 'landscape' ? 2 : 1;
    return Math.floor(Math.min(box.w, box.h * ratio * pages));
  }

  /* ---------------- lazy page images ---------------- */

  function loadAround(i) {
    const from = Math.max(0, i - 3);
    const to = Math.min(total - 1, i + 6);
    for (let k = from; k <= to; k++) {
      const img = wrap && wrap.querySelector(`img[data-index="${k}"]`);
      if (img && !img.src) img.src = img.dataset.src;
    }
  }

  function buildPages() {
    const els = [];
    sources.forEach((src, i) => {
      const el = document.createElement('div');
      el.className = 'page' + (src ? '' : ' blank');
      const isCover = i === 0 || i === total - 1;
      el.dataset.density = data.hardCover && isCover ? 'hard' : 'soft';
      if (src) {
        const img = document.createElement('img');
        img.alt = `Page ${realNumber(i)}`;
        img.decoding = 'async';
        img.draggable = false;
        img.dataset.src = src;
        img.dataset.index = String(i);
        img.addEventListener('load', () => img.classList.add('ready'), { once: true });
        el.appendChild(img);
      }
      els.push(el);
    });
    return els;
  }

  /* ---------------- book ---------------- */

  function mount() {
    const box = stageBox();
    orientation = pickOrientation(box);
    const width = bookWidth(box, orientation);
    const pageW = orientation === 'landscape' ? width / 2 : width;

    if (flip) {
      try { current = flip.getCurrentPageIndex(); } catch (e) { /* ignore */ }
      flip.destroy();
      flip = null;
    }
    stage.innerHTML = '';

    wrap = document.createElement('div');
    wrap.className = 'book-wrap';
    wrap.style.width = width + 'px';
    shadow = document.createElement('div');
    shadow.className = 'book-shadow';
    const book = document.createElement('div');
    book.className = 'book';
    book.style.width = width + 'px';
    wrap.append(shadow, book);
    stage.appendChild(wrap);

    const pages = buildPages();
    pages.forEach((p) => book.appendChild(p));

    flip = new St.PageFlip(book, {
      width: Math.round(data.pageWidth),
      height: Math.round(data.pageHeight),
      size: 'stretch',
      // the library goes single-page when the block is narrower than 2 x minWidth
      minWidth: orientation === 'portrait' ? Math.ceil(pageW * 0.75) : Math.floor(pageW * 0.6),
      maxWidth: 4000,
      minHeight: 100,
      maxHeight: 6000,
      autoSize: true,
      usePortrait: true,
      showCover: true,
      drawShadow: true,
      maxShadowOpacity: 0.45,
      flippingTime: reduceMotion ? 300 : 900,
      showPageCorners: true,
      mobileScrollSupport: false,
      swipeDistance: 24,
      startPage: Math.min(current, total - 1),
    });
    flip.loadFromHTML(pages);
    lockFoldAngle(flip);

    flip.on('flip', (e) => {
      current = e.data;
      update();
    });
    flip.on('changeOrientation', () => requestAnimationFrame(update));
    flip.on('changeState', (e) => {
      // start fetching the next pages as soon as a flip begins
      if (e.data === 'user_fold' || e.data === 'flipping') loadAround(current + (current < total - 2 ? 2 : 0));
    });

    current = flip.getCurrentPageIndex();
    update();
  }

  // Keep the page curl on a clean 45° fold. StPageFlip folds toward wherever
  // the pointer is, which gives odd shallow or steep angles. Every frame of a
  // fold (hover corner, drag, click and button flips) goes through the flip
  // controller's do(pagePos), so we remap that point: the corner lifts along a
  // 45° diagonal (hover curl and the first part of every turn), then eases
  // back to the edge so the page lands flat instead of swinging off the table.
  // The pointer's height no longer changes the angle. Page coords: x from the
  // spine, corner at x = pageWidth.
  function lockFoldAngle(pf) {
    const fc = pf.flipController;
    if (!fc || typeof fc.do !== 'function' || typeof fc.getBoundsRect !== 'function') return;
    const orig = fc.do.bind(fc);
    fc.do = (p) => {
      const calc = fc.calc;
      const rect = fc.getBoundsRect();
      if (!calc || !rect || !p) return orig(p);
      const W = rect.pageWidth;
      const H = rect.height;
      const d = Math.min(Math.max(W - p.x, 0), 2 * W);
      const peak = W * 0.5;
      const h = d <= peak ? d : (peak * (2 * W - d)) / (2 * W - peak);
      return orig({ x: p.x, y: calc.getCorner() === 'bottom' ? H - h : h });
    };
  }

  function update() {
    if (!flip) return;
    loadAround(current);
    positionShadow();
    updateControls();
    updateStrip();
    const n = realNumber(current) || realNumber(current - 1) || 1;
    const hash = n > 1 ? `#page=${n}` : ' ';
    if ((location.hash || ' ') !== hash) history.replaceState(null, '', hash === ' ' ? location.pathname + location.search : hash);
  }

  // Cast the table shadow only under the pages that are actually showing.
  // The pages that are showing, in book coordinates.
  function visibleArea() {
    const r = flip.getBoundsRect ? flip.getBoundsRect() : flip.getRender().getRect();
    if (!r) return null;
    const pw = r.pageWidth;
    let left = r.left;
    let width = r.width;
    if (flip.getOrientation() === 'portrait' || current === 0) { left = r.left + pw; width = pw; }
    else if (current >= total - 1) width = pw;
    return { left, top: r.top, width, height: r.height, pw };
  }

  function positionShadow() {
    const r = flip.getBoundsRect ? flip.getBoundsRect() : flip.getRender().getRect();
    if (!r || !shadow) return;
    const pw = r.pageWidth;
    let left = r.left;
    let width = r.width;
    if (flip.getOrientation() === 'portrait') {
      left = r.left + pw;
      width = pw;
    } else if (current === 0) {
      left = r.left + pw;
      width = pw;
    } else if (current >= total - 1) {
      width = pw;
    }
    shadow.style.left = left + 'px';
    shadow.style.top = r.top + 'px';
    shadow.style.width = width + 'px';
    shadow.style.height = r.height + 'px';
  }

  function label() {
    if (current === 0) return 'Cover';
    const portrait = flip.getOrientation() === 'portrait';
    if (current >= total - 1 && !portrait) return 'Back cover';
    if (portrait) {
      const n = realNumber(current);
      return n === realTotal ? 'Back cover' : n ? `${n} of ${realTotal}` : `– of ${realTotal}`;
    }
    const a = realNumber(current);
    const b = realNumber(current + 1);
    const nums = [a, b].filter(Boolean);
    return `${nums.join('–')} of ${realTotal}`;
  }

  function updateControls() {
    pageinfo.textContent = label();
    prevBtn.disabled = current <= 0;
    nextBtn.disabled = current >= total - 1;
  }

  /* ---------------- surfaces ---------------- */

  function surfaceUrl(name) {
    if (!name.includes('/')) return `../assets/surfaces/${name}.jpg`;
    return /^https?:/.test(name) ? name : '../' + name.replace(/^\//, '');
  }

  function setSurface(name, save) {
    const url = surfaceUrl(name);
    const img = new Image();
    table.classList.add('swapping');
    img.onload = img.onerror = () => {
      table.style.backgroundImage = `url('${url}')`;
      table.classList.remove('swapping');
    };
    img.src = url;
    surfacesEl.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s.dataset.surface === name)));
    if (save) {
      try { localStorage.setItem(`flip:${data.slug}:surface`, name); } catch (e) { /* private mode */ }
    }
  }

  function buildSurfaces() {
    const list = data.surfaces || [];
    if (list.length < 2) { surfacesEl.hidden = true; return; }
    list.forEach((name) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.dataset.surface = name;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', name.replace(/^.*\//, '').replace(/\.\w+$/, ''));
      b.title = b.getAttribute('aria-label');
      b.style.backgroundImage = `url('${surfaceUrl(name)}')`;
      b.addEventListener('click', () => setSurface(name, true));
      surfacesEl.appendChild(b);
    });
    let chosen = new URLSearchParams(location.search).get('surface');
    if (!chosen) {
      try { chosen = localStorage.getItem(`flip:${data.slug}:surface`); } catch (e) { /* ignore */ }
    }
    if (!chosen || !list.includes(chosen)) chosen = data.surface;
    if (chosen !== data.surface) setSurface(chosen, false);
    else surfacesEl.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s.dataset.surface === chosen)));
  }

  /* ---------------- controls ---------------- */

  prevBtn.addEventListener('click', () => flip && flip.flipPrev('top'));
  nextBtn.addEventListener('click', () => flip && flip.flipNext('top'));

  document.addEventListener('keydown', (e) => {
    if (!flip || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!zoom.hidden) {
      if (e.key === 'Escape') closeZoom();
      else if (e.key === 'ArrowRight' && zs <= 1.001) zoomStep(1);
      else if (e.key === 'ArrowLeft' && zs <= 1.001) zoomStep(-1);
      else if (e.key === '+' || e.key === '=') { const [x, y] = centre(); zoomAt(zs * 1.6, x, y, true); }
      else if (e.key === '-' || e.key === '_') { const [x, y] = centre(); zoomAt(zs / 1.6, x, y, true); }
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === 'z' || e.key === 'Z') { openZoom(); e.preventDefault(); return; }
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { flip.flipNext('top'); e.preventDefault(); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) { flip.flipPrev('top'); e.preventDefault(); }
    else if (e.key === 'Home') { flip.turnToPage(0); current = 0; update(); }
    else if (e.key === 'End') { flip.turnToPage(total - 1); current = total - 1; update(); }
  });

  const canFullscreen = document.fullscreenEnabled || document.webkitFullscreenEnabled;
  if (!canFullscreen) fsBtn.hidden = true;
  fsBtn.addEventListener('click', () => {
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else {
      (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
    }
  });

  if (data.download) {
    dlBtn.href = data.download;
    dlBtn.hidden = false;
  }

  window.addEventListener('hashchange', () => {
    if (!flip) return;
    const i = startPage();
    if (i !== current) { flip.turnToPage(i); current = i; update(); }
  });

  // Re-mount when the orientation we want changes; otherwise just resize.
  let resizeTimer = null;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!flip) return;
      const box = stageBox();
      const want = pickOrientation(box);
      if (want !== orientation) return mount();
      const width = bookWidth(box, orientation);
      wrap.style.width = width + 'px';
      wrap.querySelector('.stf__parent').style.width = width + 'px';
      flip.update();
      requestAnimationFrame(positionShadow);
    }, 120);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  document.addEventListener('fullscreenchange', onResize);

  /* ---------------- thumbnail strip ---------------- */

  const strip = document.getElementById('strip');
  const stripScroll = document.getElementById('stripScroll');
  const pagesBtn = document.getElementById('pagesBtn');
  const thumbEls = [];

  function buildStrip() {
    sources.forEach((src, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb' + (src ? '' : ' blank');
      b.setAttribute('role', 'listitem');
      b.dataset.index = String(i);
      // cover sits alone; after that pages pair up into spreads
      if (i === 0 || i % 2 === 1) b.classList.add('starts');
      const n = realNumber(i);
      const name = i === 0 ? 'Cover' : n === realTotal && i === total - 1 ? 'Back cover' : n ? `Page ${n}` : 'Blank page';
      b.setAttribute('aria-label', name);
      b.title = name;
      if (src) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        img.src = data.thumbs[data.pages.indexOf(src)];
        img.style.aspectRatio = `${data.pageWidth} / ${data.pageHeight}`;
        b.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.style.aspectRatio = `${data.pageWidth} / ${data.pageHeight}`;
        b.appendChild(ph);
      }
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = i === 0 ? 'Cover' : n || '';
      b.appendChild(num);
      b.addEventListener('click', () => goTo(i));
      stripScroll.appendChild(b);
      thumbEls.push(b);
    });
  }

  function visibleIndexes() {
    if (!flip || flip.getOrientation() === 'portrait') return [current];
    if (current === 0) return [0];
    if (current >= total - 1) return [total - 1];
    const left = current % 2 === 1 ? current : current - 1;
    return [left, left + 1].filter((k) => k < total);
  }

  function updateStrip() {
    const vis = visibleIndexes();
    thumbEls.forEach((t, i) => t.setAttribute('aria-current', vis.includes(i) ? 'page' : 'false'));
    if (strip.hidden) return;
    const el = thumbEls[vis[0]];
    if (!el) return;
    const sl = stripScroll.scrollLeft;
    const left = el.offsetLeft - stripScroll.offsetLeft;
    const right = left + el.offsetWidth * vis.length;
    if (left < sl + 24 || right > sl + stripScroll.clientWidth - 24) {
      stripScroll.scrollTo({ left: left - (stripScroll.clientWidth - el.offsetWidth * vis.length) / 2, behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  }

  function setStrip(open, save) {
    strip.hidden = !open;
    pagesBtn.setAttribute('aria-expanded', String(open));
    pagesBtn.classList.toggle('on', open);
    if (save) { try { localStorage.setItem('flip:strip', open ? '1' : '0'); } catch (e) { /* ignore */ } }
    if (open) requestAnimationFrame(() => { updateStrip(); });
  }

  function goTo(i) {
    if (!flip) return;
    i = Math.max(0, Math.min(total - 1, i));
    loadAround(i);
    if (visibleIndexes().includes(i)) return;
    const near = Math.abs(i - current) <= 2;
    if (near || !reduceMotion) flip.flip(i, 'top');
    else { flip.turnToPage(i); current = i; update(); }
  }

  pagesBtn.addEventListener('click', () => setStrip(strip.hidden, true));

  /* ---------------- zoom ---------------- */

  const zoom = document.getElementById('zoom');
  const zView = document.getElementById('zoomView');
  const zContent = document.getElementById('zoomContent');
  const zLevel = document.getElementById('zLevel');
  const zHint = document.getElementById('zHint');
  const MAX_SCALE = 4;
  let zs = 1, zx = 0, zy = 0;          // scale and translation of the content
  let zBase = { w: 0, h: 0 };          // fitted size of the content at scale 1
  let zPages = [];                     // indexes shown in the zoom view
  let lastFocus = null;

  function zoomSrc(i) {
    const src = sources[i];
    return src ? data.zoom[data.pages.indexOf(src)] : null;
  }

  function renderZoomPages(idx) {
    zPages = idx;
    zContent.innerHTML = '';
    idx.forEach((i) => {
      const el = document.createElement('div');
      el.className = 'zpage';
      const src = sources[i];
      if (src) {
        const img = document.createElement('img');
        img.alt = `Page ${realNumber(i)}`;
        img.draggable = false;
        img.src = src; // the page image is already cached: show it straight away
        const hi = new Image();
        hi.decoding = 'async';
        hi.onload = () => { img.src = hi.src; el.classList.add('sharp'); };
        hi.src = zoomSrc(i);
        el.appendChild(img);
      }
      zContent.appendChild(el);
    });
    fitZoom();
    zPrevBtn.disabled = idx[0] <= 0;
    zNextBtn.disabled = idx[idx.length - 1] >= total - 1;
  }

  function fitZoom() {
    const pad = window.innerWidth < 640 ? 8 : 32;
    const bar = 72;
    const vw = zView.clientWidth - pad * 2;
    const vh = zView.clientHeight - pad * 2 - bar;
    const n = zPages.length || 1;
    const r = (data.pageWidth * n) / data.pageHeight;
    const w = Math.min(vw, vh * r);
    zBase = { w, h: w / r };
    zContent.style.width = zBase.w + 'px';
    zContent.style.height = zBase.h + 'px';
    zs = 1; zx = 0; zy = 0;
    applyZoom(false);
  }

  function clampPan() {
    const vw = zView.clientWidth, vh = zView.clientHeight;
    const w = zBase.w * zs, h = zBase.h * zs;
    // content is centred at (0,0); keep its edges past the screen edges when bigger
    const mx = Math.max(0, (w - vw) / 2 + 24);
    const my = Math.max(0, (h - vh) / 2 + 24 + 40);
    zx = Math.min(mx, Math.max(-mx, zx));
    zy = Math.min(my, Math.max(-my, zy));
  }

  function applyZoom(animate) {
    clampPan();
    zContent.classList.toggle('animate', !!animate && !reduceMotion);
    zContent.style.transform = `translate(-50%, -50%) translate(${zx}px, ${zy}px) scale(${zs})`;
    zLevel.textContent = Math.round(zs * 100) + '%';
    zOutBtn.disabled = zs <= 1.001;
    zInBtn.disabled = zs >= MAX_SCALE - 0.001;
    zView.classList.toggle('zoomed', zs > 1.001);
  }

  // Zoom to scale s keeping the screen point (px, py) still.
  function zoomAt(s, px, py, animate) {
    s = Math.min(MAX_SCALE, Math.max(1, s));
    const r = zView.getBoundingClientRect();
    const cx = px - r.left - r.width / 2;
    const cy = py - r.top - r.height / 2;
    zx = cx - ((cx - zx) * s) / zs;
    zy = cy - ((cy - zy) * s) / zs;
    zs = s;
    applyZoom(animate);
  }

  function centre() {
    const r = zView.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }

  function openZoom(at) {
    if (!flip || !zoom.hidden) return;
    lastFocus = document.activeElement;
    // where on the showing pages the click landed, as a fraction
    let frac = null;
    if (at && at.x != null && wrap) {
      const a = visibleArea();
      const wr = wrap.getBoundingClientRect();
      if (a) frac = [(at.x - wr.left - a.left) / a.width, (at.y - wr.top - a.top) / a.height];
    }
    zoom.hidden = false;
    document.body.classList.add('zooming');
    renderZoomPages(visibleIndexes());
    if (frac) {
      const r = zContent.getBoundingClientRect();
      const px = r.left + frac[0] * r.width, py = r.top + frac[1] * r.height;
      zoomAt(2.5, px, py, false);
      // bring the spot that was clicked under the pointer
      zx += at.x - px; zy += at.y - py;
      applyZoom(false);
    }
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    zHint.textContent = coarse ? 'Pinch or double-tap to zoom, tap the edge to turn' : 'Click to zoom in  ·  Shift-click to zoom out  ·  Click the edge to turn';
    zHint.classList.remove('show'); void zHint.offsetWidth; zHint.classList.add('show');
    zCloseBtn.focus({ preventScroll: true });
  }

  function closeZoom() {
    if (zoom.hidden) return;
    zoom.hidden = true;
    hideTip();
    document.body.classList.remove('zooming');
    zContent.innerHTML = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  // Step through the book while zoomed; the book underneath follows.
  function zoomStep(dir) {
    const vis = zPages;
    let i = dir > 0 ? vis[vis.length - 1] + 1 : vis[0] - 1;
    if (i < 0 || i >= total) return;
    flip.turnToPage(i);
    current = flip.getCurrentPageIndex();
    update();
    renderZoomPages(visibleIndexes());
  }

  const zPrevBtn = document.getElementById('zPrev');
  const zNextBtn = document.getElementById('zNext');
  const zInBtn = document.getElementById('zIn');
  const zOutBtn = document.getElementById('zOut');
  const zCloseBtn = document.getElementById('zClose');
  document.getElementById('zoomBtn').addEventListener('click', () => openZoom());
  zCloseBtn.addEventListener('click', closeZoom);
  zPrevBtn.addEventListener('click', () => zoomStep(-1));
  zNextBtn.addEventListener('click', () => zoomStep(1));
  zInBtn.addEventListener('click', () => { const [x, y] = centre(); zoomAt(zs * 1.6, x, y, true); });
  zOutBtn.addEventListener('click', () => { const [x, y] = centre(); zoomAt(zs / 1.6, x, y, true); });

  // wheel or trackpad pinch zooms toward the pointer; drag to move around
  zView.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    zoomAt(zs * Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY, false);
  }, { passive: false });

  // 'prev' / 'next' near the outer edges of the pages (or the space beside them)
  function zoomZone(x) {
    const r = zContent.getBoundingClientRect();
    const pageW = r.width / (zPages.length || 1);
    const band = Math.max(44, Math.min(pageW * 0.14, 130));
    if (x < r.left + band && r.left + band > 0 && !zPrevBtn.disabled) return 'prev';
    if (x > r.right - band && r.right - band < window.innerWidth && !zNextBtn.disabled) return 'next';
    return null;
  }

  let shiftDown = false;
  let lastMouse = null;
  function zoomCursor(e) {
    if (e) lastMouse = { x: e.clientX, y: e.clientY };
    if (!lastMouse || zoom.hidden) return;
    if (drag && moved) { zView.style.cursor = 'grabbing'; hideTip(); return; }
    const z = zoomZone(lastMouse.x);
    if (z) {
      zView.style.cursor = 'pointer';
      if (finePointer.matches) showTip(z === 'prev' ? 'Previous page' : 'Next page', lastMouse.x, lastMouse.y);
      return;
    }
    const out = shiftDown || zs >= MAX_SCALE - 0.001;
    zView.style.cursor = out ? (zs > 1.001 ? 'zoom-out' : 'default') : 'zoom-in';
    if (finePointer.matches) showTip(out ? 'Shift-click to zoom out' : 'Click to zoom in  ·  Shift-click to zoom out', lastMouse.x, lastMouse.y);
  }
  zView.addEventListener('mouseleave', hideTip);
  window.addEventListener('keydown', (e) => { if (e.key === 'Shift') { shiftDown = true; zoomCursor(); } });
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') { shiftDown = false; zoomCursor(); } });

  // pointers: one pointer drags, two pinch; a quick second tap toggles zoom
  const pts = new Map();
  let pinch = null, drag = null, lastTap = 0, lastTapXY = [0, 0], moved = false;
  zView.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.zoom-bar')) return;
    zView.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) { drag = { x: e.clientX, y: e.clientY, zx, zy }; moved = false; }
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: zs, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2, zx, zy };
      drag = null; moved = true;
    }
  });
  zView.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') { shiftDown = e.shiftKey; zoomCursor(e); }
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      // zoom about the starting midpoint, then follow the fingers
      zs = pinch.s; zx = pinch.zx; zy = pinch.zy;
      zoomAt(pinch.s * (d / pinch.d), pinch.mx, pinch.my, false);
      zx += mx - pinch.mx; zy += my - pinch.my;
      applyZoom(false);
    } else if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      zx = drag.zx + dx; zy = drag.zy + dy;
      applyZoom(false);
    }
  });
  function endPointer(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 1) { const [p] = [...pts.values()]; drag = { x: p[0], y: p[1], zx, zy }; }
    if (pts.size === 0) {
      drag = null;
      if (!moved && e.type === 'pointerup') {
        const edge = zoomZone(e.clientX);
        if (edge) { zoomStep(edge === 'next' ? 1 : -1); lastTap = 0; zoomCursor(e); return; }
        if (e.pointerType === 'mouse') {
          // click zooms in, shift-click zooms out
          if (e.shiftKey || shiftDown) zoomAt(zs / 2, e.clientX, e.clientY, true);
          else zoomAt(zs * 2, e.clientX, e.clientY, true);
          zoomCursor(e);
          return;
        }
        const now = Date.now();
        if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapXY[0], e.clientY - lastTapXY[1]) < 30) {
          if (zs > 1.001) { zs = 1; zx = 0; zy = 0; applyZoom(true); }
          else zoomAt(2.5, e.clientX, e.clientY, true);
          lastTap = 0;
        } else { lastTap = now; lastTapXY = [e.clientX, e.clientY]; }
      }
    }
  }
  zView.addEventListener('pointerup', endPointer);
  zView.addEventListener('pointercancel', endPointer);
  // Safari trackpad pinch
  zView.addEventListener('gesturestart', (e) => e.preventDefault());
  zView.addEventListener('gesturechange', (e) => e.preventDefault());

  // Pinching the book itself opens the zoom view on phones and tablets.
  stage.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2 && zoom.hidden) { e.preventDefault(); openZoom(); }
  }, { passive: false });

  window.addEventListener('resize', () => { if (!zoom.hidden) fitZoom(); });


  /* ---------------- click to zoom (mouse) ---------------- */

  // On mouse/trackpad screens the middle of the pages opens the zoom view and
  // the outer edges turn the page; touch keeps tap-to-turn and pinch-to-zoom.
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const tip = document.createElement('div');
  tip.className = 'cursor-tip';
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);
  let tipTimer = null;

  function showTip(text, x, y) {
    if (tip.textContent !== text) tip.textContent = text;
    // keep the tooltip on screen near the right and bottom edges
    const w = tip.offsetWidth || 160, h = tip.offsetHeight || 28;
    const tx = x + 18 + w > window.innerWidth - 8 ? x - w - 12 : x + 18;
    const ty = y + 20 + h > window.innerHeight - 8 ? y - h - 12 : y + 20;
    tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
    if (!tip.classList.contains('on')) {
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => tip.classList.add('on'), 350);
    }
  }
  function hideTip() { clearTimeout(tipTimer); tip.classList.remove('on'); }

  // 'zoom' over the middle of the showing pages, 'prev'/'next' near the outer edges.
  function bookZone(x, y) {
    if (!flip || !wrap) return null;
    const a = visibleArea();
    if (!a) return null;
    const wr = wrap.getBoundingClientRect();
    const L = wr.left + a.left, T = wr.top + a.top, R = L + a.width, B = T + a.height;
    if (x < L || x > R || y < T || y > B) return null;
    const band = Math.max(48, Math.min(a.pw * 0.16, 140));
    if (x < L + band) return current > 0 ? 'prev' : 'zoom';
    if (x > R - band) return current < total - 1 ? 'next' : 'zoom';
    return 'zoom';
  }

  function flipState() {
    try { return flip.getState(); } catch (e) { return 'read'; }
  }

  stage.addEventListener('mousemove', (e) => {
    if (!finePointer.matches || !flip) return;
    const z = flipState() === 'read' ? bookZone(e.clientX, e.clientY) : null;
    stage.classList.toggle('zoom-cursor', z === 'zoom');
    stage.classList.toggle('flip-cursor', z === 'prev' || z === 'next');
    if (z === 'zoom' && !e.buttons) showTip('Click to zoom  ·  Z', e.clientX, e.clientY);
    else hideTip();
  });
  stage.addEventListener('mouseleave', () => { hideTip(); stage.classList.remove('zoom-cursor', 'flip-cursor'); });

  // Keep the middle of the page away from the flip library: a click there zooms.
  let zoomPress = null;
  stage.addEventListener('mousedown', (e) => {
    if (!finePointer.matches || e.button !== 0 || flipState() !== 'read') return;
    if (bookZone(e.clientX, e.clientY) !== 'zoom') return;
    e.stopPropagation();
    e.preventDefault();
    zoomPress = { x: e.clientX, y: e.clientY };
  }, true);
  window.addEventListener('mouseup', (e) => {
    if (!zoomPress) return;
    const p = zoomPress;
    zoomPress = null;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) return;
    hideTip();
    openZoom({ x: e.clientX, y: e.clientY });
  }, true);

  /* ---------------- go ---------------- */

  buildSurfaces();
  buildStrip();
  {
    let saved = null;
    try { saved = localStorage.getItem('flip:strip'); } catch (e) { /* ignore */ }
    const roomy = window.innerHeight >= 700 && window.innerWidth >= 900;
    setStrip(saved === null ? roomy : saved === '1', false);
  }
  if (window.ResizeObserver) new ResizeObserver(onResize).observe(stage);
  function start() {
    if (!window.St || !window.St.PageFlip) {
      loading.textContent = 'Sorry, the flipbook could not load.';
      return;
    }
    mount();
    if (current === 0 && !sessionStorage.getItem('flip:hinted')) {
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent = window.matchMedia('(pointer: coarse)').matches ? 'Swipe or tap the page edge to turn' : 'Click a page corner or use the arrow keys';
      stage.appendChild(hint);
      try { sessionStorage.setItem('flip:hinted', '1'); } catch (e) { /* ignore */ }
    }
  }
  // Wait for the cover so the book appears in one piece.
  const cover = new Image();
  cover.onload = cover.onerror = start;
  cover.src = sources[current] || sources[0];
})();
