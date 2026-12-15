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
    const n = realNumber(current) || realNumber(current - 1) || 1;
    const hash = n > 1 ? `#page=${n}` : ' ';
    if ((location.hash || ' ') !== hash) history.replaceState(null, '', hash === ' ' ? location.pathname + location.search : hash);
  }

  // Cast the table shadow only under the pages that are actually showing.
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

  /* ---------------- go ---------------- */

  buildSurfaces();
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
