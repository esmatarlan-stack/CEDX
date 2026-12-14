/* Use Case Studio — deterministic timeline runtime (Gemini Canvas build).
 * Adds: a stage that scales the page to fit any preview, an autoplay player, an error banner,
 * and in-browser GIF / MP4 / PNG export (loads uc-export.js from the same folder on demand).
 * Every visual state is a pure function of time t, so the renderer can
 * seek to any frame and screenshot it. No CSS animations / setTimeout.
 *
 *   const T = UC.timeline({ duration: 12 });
 *   T.show('#popup', 1.2, { anim: 'pop' });
 *   T.tap('#popup .spin-btn', 2.4);
 *   ...
 *   UC.seek(3.1)  // renderer calls this
 */
(function () {
  const ease = {
    linear: (p) => p,
    out: (p) => 1 - Math.pow(1 - p, 3),
    inOut: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    back: (p) => { const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); },
  };
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const prog = (t, at, dur, e = 'out') => (dur <= 0 ? (t >= at ? 1 : 0) : ease[e](clamp((t - at) / dur)));
  const lerp = (a, b, p) => a + (b - a) * p;
  const $ = (s) => (typeof s === 'string' ? document.querySelector(s) : s);
  const $$ = (s) => (typeof s === 'string' ? [...document.querySelectorAll(s)] : [s]);

  const snapshots = new Map(); // el -> {style, className, text?, html?}
  function snap(el, withText) {
    if (!el) throw new Error('UC: element not found');
    let s = snapshots.get(el);
    if (!s) { s = { style: el.getAttribute('style') || '', cls: el.className, hidden: el.hasAttribute('data-uc-hidden') }; snapshots.set(el, s); }
    if (withText && s.html === undefined) s.html = el.innerHTML;
    if (withText === 'value' && s.value === undefined) s.value = el.value ?? '';
    return el;
  }
  function restore() {
    for (const [el, s] of snapshots) {
      el.setAttribute('style', s.style); el.className = s.cls;
      if (s.hidden) el.setAttribute('data-uc-hidden', ''); else el.removeAttribute('data-uc-hidden');
      if (s.html !== undefined) el.innerHTML = s.html;
      if (s.value !== undefined) el.value = s.value;
    }
  }

  const ANIMS = {
    fade: (p) => ({ opacity: p }),
    up: (p) => ({ opacity: p, transform: `translateY(${(1 - p) * 24}px)` }),
    down: (p) => ({ opacity: p, transform: `translateY(${-(1 - p) * 24}px)` }),
    left: (p) => ({ opacity: p, transform: `translateX(${(1 - p) * 40}px)` }),
    right: (p) => ({ opacity: p, transform: `translateX(${-(1 - p) * 40}px)` }),
    pop: (p) => ({ opacity: clamp(p * 1.6), transform: `scale(${0.86 + 0.14 * p})` }),
    sheet: (p) => ({ transform: `translateY(${(1 - p) * 100}%)` }),
    slideR: (p) => ({ transform: `translateX(${(1 - p) * 110}%)` }),
    slideL: (p) => ({ transform: `translateX(${-(1 - p) * 110}%)` }),
    none: () => ({}),
  };
  function applyStyle(el, o) { for (const k in o) el.style[k] = o[k]; }

  class Timeline {
    constructor(opts = {}) {
      this.duration = opts.duration || 10;
      this.actions = [];
      this.cursorMode = opts.cursor || (document.documentElement.dataset.surface === 'mobile' ? 'tap' : 'arrow');
      this.cursorStart = opts.cursorStart || null; // [x,y]
      this.moves = []; this.taps = [];
    }
    _add(at, fn) { this.actions.push({ at, fn, i: this.actions.length }); return this; }

    /** Reveal an element that has data-uc-hidden. */
    show(sel, at, o = {}) {
      const anim = ANIMS[o.anim || 'up'], dur = o.dur ?? 0.45, e = o.ease || (o.anim === 'pop' ? 'back' : 'out');
      $$(sel).forEach((el, k) => { snap(el); const st = at + (o.stagger || 0) * k;
        this._add(st, (t) => { el.removeAttribute('data-uc-hidden'); applyStyle(el, anim(prog(t, st, dur, e))); }); });
      return this;
    }
    hide(sel, at, o = {}) {
      const anim = ANIMS[o.anim || 'fade'], dur = o.dur ?? 0.35;
      $$(sel).forEach((el) => { snap(el);
        this._add(at, (t) => { const p = prog(t, at, dur); if (p >= 1) { el.setAttribute('data-uc-hidden', ''); return; } applyStyle(el, anim(1 - p)); }); });
      return this;
    }
    /** Add/remove a class at time at (e.g. pressed state, selected tab). */
    cls(sel, name, at, o = {}) {
      $$(sel).forEach((el) => { snap(el); this._add(at, (t) => { if (o.until !== undefined && t >= o.until) return; el.classList.add(name); }); });
      return this;
    }
    /** Replace innerHTML at time at. */
    text(sel, html, at) { $$(sel).forEach((el) => { snap(el, true); this._add(at, () => { el.innerHTML = html; }); }); return this; }
    /** Typewriter into an input/textarea (value) or any element (text). */
    type(sel, str, at, o = {}) {
      const el = $(sel), cps = o.cps || 16, isInput = 'value' in el && el.tagName !== 'BUTTON';
      snap(el, isInput ? 'value' : true);
      this._add(at, (t) => { const n = Math.min(str.length, Math.floor((t - at) * cps)); if (isInput) el.value = str.slice(0, n); else el.textContent = str.slice(0, n); if (o.caret && n < str.length && isInput === false) el.textContent += '|'; });
      return this;
    }
    /** Clear an input at time at (e.g. after "send"). */
    clear(sel, at) { const el = $(sel); snap(el, 'value'); this._add(at, () => { el.value = ''; }); return this; }
    /** Vertical scroll of a container's content: translates the first child (or o.inner). */
    scroll(sel, toY, at, dur = 0.9, o = {}) {
      const box = $(sel), inner = o.inner ? $(o.inner) : box.firstElementChild; snap(inner);
      const key = '__ucScroll';
      this._add(at, (t) => { const from = inner[key] || 0; const y = lerp(from, toY, prog(t, at, dur, 'inOut')); inner.style.transform = `translateY(${-y}px)`; inner.__ucScrollTmp = y; });
      this._add(at + dur + 1e-4, () => { inner[key] = toY; });
      this._scrollInners = this._scrollInners || new Set(); this._scrollInners.add(inner);
      return this;
    }
    /** Horizontal scroll of a track (carousel). */
    scrollX(sel, toX, at, dur = 0.7) {
      const el = $(sel); snap(el); const key = '__ucScrollX';
      this._add(at, (t) => { const from = el[key] || 0; el.style.transform = `translateX(${-lerp(from, toX, prog(t, at, dur, 'inOut'))}px)`; });
      this._add(at + dur + 1e-4, () => { el[key] = toX; });
      this._scrollXs = this._scrollXs || new Set(); this._scrollXs.add(el);
      return this;
    }
    /** Animate a numeric CSS property: width %, rotation etc. */
    tween(sel, prop, from, to, at, dur, o = {}) {
      const unit = o.unit ?? '', fmt = o.fmt;
      $$(sel).forEach((el) => { snap(el); this._add(at, (t) => { const v = lerp(from, to, prog(t, at, dur, o.ease || 'inOut')); el.style[prop] = fmt ? fmt(v) : v + unit; }); });
      return this;
    }
    /** Rotate (wheel spin). Ends at `deg`. */
    spin(sel, deg, at, dur = 3.2) { return this.tween(sel, 'transform', 0, deg, at, dur, { fmt: (v) => `rotate(${v}deg)`, ease: 'out' }); }
    /** Fill a progress bar width. */
    progress(sel, from, to, at, dur = 1) { return this.tween(sel, 'width', from, to, at, dur, { unit: '%' }); }
    /** Countdown digits. Element children [data-cd=d|h|m|s] (or single text). Ticks 1/s from `seconds` starting at 0. */
    countdown(sel, seconds, o = {}) {
      const el = $(sel); snap(el, true); const startAt = o.at || 0;
      this._add(0, (t) => { let r = Math.max(0, Math.floor(seconds - Math.max(0, t - startAt)));
        const d = Math.floor(r / 86400), h = Math.floor((r % 86400) / 3600), m = Math.floor((r % 3600) / 60), s = r % 60;
        const map = { d, h, m, s }; const slots = el.querySelectorAll('[data-cd]');
        if (slots.length) slots.forEach((x) => { x.textContent = String(map[x.dataset.cd]).padStart(2, '0'); });
        else el.textContent = [h, m, s].map((v) => String(v).padStart(2, '0')).join(':'); });
      return this;
    }
    /** Chat helper: typing dots then message. `msg` must be data-uc-hidden; `dots` optional typing indicator element. */
    reply(msgSel, at, o = {}) {
      const think = o.think ?? 0.9;
      if (o.dots) { this.show(o.dots, at, { anim: 'fade', dur: 0.2 }); this.hide(o.dots, at + think, { dur: 0.01 }); }
      this.show(msgSel, at + (o.dots ? think : 0), { anim: o.anim || 'up', dur: 0.35 });
      if (o.autoscroll) this.chatScroll(o.autoscroll, at + (o.dots ? think : 0));
      return this;
    }
    /** Keep a chat body pinned to bottom: at time `at`, scroll so content bottom is visible. Computed live. */
    chatScroll(bodySel, at, dur = 0.35) {
      const box = $(bodySel), inner = box.firstElementChild; snap(inner);
      this._add(at, (t) => { const over = Math.max(0, inner.scrollHeight - box.clientHeight); const from = inner.__ucChat || 0;
        const y = lerp(from, over, prog(t, at, dur, 'out')); inner.style.transform = `translateY(${-y}px)`; inner.__ucChatNow = y; });
      this._add(at + dur + 1e-4, () => { inner.__ucChat = inner.__ucChatNow; });
      this._chatInners = this._chatInners || new Set(); this._chatInners.add(inner);
      return this;
    }
    /** Pointer: move to element center (or [x,y]) arriving at `at`, travelling `dur` s. */
    move(target, at, dur = 0.6) { this.moves.push({ target, at, dur }); return this; }
    /** Tap / click at element center (or [x,y]). Adds a pressed class to the element briefly. */
    tap(target, at, o = {}) {
      if (o.move !== false) this.move(target, at, o.travel ?? 0.6);
      this.taps.push({ target, at });
      if (typeof target === 'string' && o.press !== false) this.cls(target, 'uc-pressed', at, { until: at + 0.22 });
      return this;
    }
    /** Pointer rest position when idle. */
    cursorAt(xy) { this.cursorStart = xy; return this; }

    _pt(target) {
      if (Array.isArray(target)) return { x: target[0], y: target[1] };
      const el = $(target); if (!el) throw new Error('UC: tap target not found ' + target);
      const r = el.getBoundingClientRect(), st = stageBox();
      return { x: (r.left - st.left) / st.s + r.width / st.s / 2, y: (r.top - st.top) / st.s + r.height / st.s / 2 };
    }
    seek(t) {
      restore();
      (this._scrollInners || []).forEach((i) => { i.__ucScroll = 0; });
      (this._scrollXs || []).forEach((i) => { i.__ucScrollX = 0; });
      (this._chatInners || []).forEach((i) => { i.__ucChat = 0; });
      const acts = this.actions.filter((a) => a.at <= t + 1e-9).sort((a, b) => a.at - b.at || a.i - b.i);
      for (const a of acts) a.fn(t);
      (window.UC_FRAME_HOOKS || []).forEach((f) => { try { f(t); } catch (e) {} });
      this._pointer(t);
    }
    _pointer(t) {
      const cur = document.getElementById('uc-cursor'), ring = document.getElementById('uc-tap');
      if (!cur) return;
      const W = SURF.w, H = SURF.h;
      let pos = this.cursorStart ? { x: this.cursorStart[0], y: this.cursorStart[1] } : { x: W * 0.72, y: H * 0.78 };
      const moves = [...this.moves].sort((a, b) => a.at - b.at);
      let active = false;
      for (const m of moves) {
        const start = m.at - m.dur;
        if (t < start) break;
        const to = this._pt(m.target);
        const p = prog(t, start, m.dur, 'inOut');
        pos = { x: lerp(pos.x, to.x, p), y: lerp(pos.y, to.y, p) };
        active = true;
      }
      if (this.cursorMode === 'arrow') {
        cur.style.display = 'block';
        cur.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
        const tp = this.taps.find((k) => t >= k.at && t < k.at + 0.35);
        ring.style.display = tp ? 'block' : 'none';
        if (tp) { const p = (t - tp.at) / 0.35; ring.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%,-50%) scale(${0.4 + p})`; ring.style.opacity = 1 - p; }
      } else {
        // mobile: translucent finger dot, visible ~0.5s around each tap + during moves toward a tap
        const tp = this.taps.find((k) => t >= k.at - 0.45 && t < k.at + 0.35);
        cur.style.display = tp ? 'block' : 'none';
        if (tp) { const press = t >= tp.at && t < tp.at + 0.2; const fadeIn = clamp((t - (tp.at - 0.45)) / 0.15), fadeOut = 1 - clamp((t - (tp.at + 0.2)) / 0.15);
          cur.style.opacity = Math.min(fadeIn, fadeOut); cur.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%,-50%) scale(${press ? 0.82 : 1})`; }
        ring.style.display = 'none';
      }
    }
  }

  function mountPointer() {
    if (document.getElementById('uc-cursor')) return;
    const mobile = document.documentElement.dataset.surface === 'mobile';
    const cur = document.createElement('div'); cur.id = 'uc-cursor'; cur.className = mobile ? 'uc-finger' : 'uc-arrow';
    if (!mobile) cur.innerHTML = '<svg width="22" height="30" viewBox="0 0 22 30"><path d="M1.5 1.5v23.2l6-5.6 4 9.2 4.1-1.8-4-9h8.3z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const ring = document.createElement('div'); ring.id = 'uc-tap'; ring.className = 'uc-click-ring';
    (document.getElementById('uc-stage') || document.body).append(cur, ring);
  }

  // ================= stage, player, error banner, export (Gemini Canvas build) =================
  // UI language follows the viewer's browser: Turkish for tr-*, English otherwise.
  const T_ = /^tr/i.test(navigator.language || '') ? {
    copy: 'Gem için kopyala', copied: 'Kopyalandı ✓', close: 'Kapat', err: 'Hata: ', play: 'Oynat / durdur', sec: 'sn', dec: ',', download: 'İndir',
    noTimeline: 'UC.timeline() hiç çalışmadı; timeline script\'i eksik ya da başında hata var.', badImgs: ' görsel yüklenemedi (gri/boş görünür).',
    making: 'hazırlanıyor…', preparing: 'Hazırlanıyor', keepOpen: 'Bu sekme açık kalsın. Uzun animasyonlarda 1–3 dakika sürebilir.', cancel: 'Vazgeç',
    ready: 'hazır', hint: 'İndirme başlamadıysa <b>İndir</b>\'e bas. O da çalışmazsa önizlemeye sağ tıklayıp “Farklı kaydet” de.',
    missing: 'görsel dosyaya eklenemedi (sitenin sunucusu izin vermedi). Gem\'e “bu görselleri başka ürünlerle değiştir” diyebilirsin.', failed: 'oluşturulamadı',
    images: 'Görseller hazırlanıyor', frame: 'Kare', drawing: 'Kare çiziliyor',
    prodFail: 'Bazı ürün görselleri siteden alınamadı.', siteLoading: 'Sitenin görüntüsü alınıyor…', siteFail: 'Sitenin görüntüsü alınamadı (site otomatik ziyaretleri engelliyor olabilir).',
  } : {
    copy: 'Copy for the Gem', copied: 'Copied ✓', close: 'Close', err: 'Error: ', play: 'Play / pause', sec: 's', dec: '.', download: 'Download',
    noTimeline: 'UC.timeline() never ran; the timeline script is missing or fails at the start.', badImgs: ' image(s) failed to load (shown grey/empty).',
    making: 'in progress…', preparing: 'Preparing', keepOpen: 'Keep this tab open. Long animations can take 1–3 minutes.', cancel: 'Cancel',
    ready: 'ready', hint: 'If the download did not start, press <b>Download</b>. If that fails too, right-click the preview and choose “Save as”.',
    missing: 'image(s) could not be embedded (the site\'s server refused). You can ask the Gem to swap them for other products.', failed: 'could not be created',
    images: 'Preparing images', frame: 'Frame', drawing: 'Drawing frame',
    prodFail: 'Some product photos could not be taken from the site.', siteLoading: 'Capturing the website…', siteFail: 'Could not capture the website (it may block automated visits).',
  };
  window.UC_I18N = T_;
  const SCRIPT_SRC = (document.currentScript && document.currentScript.src) || '';
  const BASE = SCRIPT_SRC.replace(/[^/]*(\?.*)?$/, '');
  const RAW = /[?&]raw\b/.test(location.search); // ?raw = plain page (old render.py pipeline), no player
  const SIZES = { web: [1280, 720], mobile: [390, 844] };
  const SURF = { name: 'web', w: 1280, h: 720 };
  function readSurface() {
    const d = document.documentElement.dataset, name = d.surface === 'mobile' ? 'mobile' : 'web';
    SURF.name = name; SURF.w = +d.w || SIZES[name][0]; SURF.h = +d.h || SIZES[name][1];
  }
  readSurface();
  // Insider component fonts (Poppins) + default body font (Inter). Brand fonts are linked by the page itself.
  if (!RAW && !document.querySelector('link[data-uc-fonts]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.crossOrigin = 'anonymous'; l.setAttribute('data-uc-fonts', '');
    l.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Poppins:wght@400;500;600;700;800&display=swap';
    document.head.appendChild(l);
  }

  let current = null, stage = null, ui = null;
  function stageBox() {
    if (!stage) return { left: 0, top: 0, s: 1 };
    const r = stage.getBoundingClientRect();
    return { left: r.left, top: r.top, s: r.width / SURF.w || 1 };
  }

  // ---------- messages (errors / warnings) ----------
  const pending = [], seenMsg = new Set();
  function copyText(txt) {
    const fallback = () => { const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); };
    try { navigator.clipboard.writeText(txt).catch(fallback); } catch (e) { fallback(); }
  }
  function note(kind, msg, copy) {
    if (!ui) { pending.push([kind, msg, copy]); return; }   // shown once the bar exists (errors thrown before the page starts)
    if (seenMsg.has(kind + msg)) return; seenMsg.add(kind + msg);
    const n = document.createElement('div'); n.className = 'note ' + kind;
    const p = document.createElement('p'); p.textContent = msg; p.title = msg;
    const b = document.createElement('button'); b.textContent = T_.copy;
    b.onclick = () => { copyText(copy || msg); b.textContent = T_.copied; setTimeout(() => (b.textContent = T_.copy), 1800); };
    const x = document.createElement('button'); x.textContent = '✕'; x.title = T_.close; x.onclick = () => { n.remove(); fit(); };
    n.append(p, b, x); ui.querySelector('.notes').appendChild(n); fit();
  }
  const report = (m) => note('err', T_.err + m, 'The Canvas preview shows this error. Fix it and rewrite the whole page: ' + m);
  addEventListener('error', (e) => { if (e.message) report(e.message + (e.lineno ? ' (line ' + e.lineno + ')' : '')); });
  addEventListener('unhandledrejection', (e) => report(String((e.reason && e.reason.message) || e.reason)));

  // ---------- stage ----------
  function mountStage() {
    if (stage || RAW) return; readSurface();
    stage = document.createElement('div'); stage.id = 'uc-stage';
    stage.style.width = SURF.w + 'px'; stage.style.height = SURF.h + 'px';
    [...document.body.childNodes].forEach((n) => {
      if (n.nodeType === 1 && (n.tagName === 'SCRIPT' || n.id === 'uc-ui' || n.id === 'uc-modal')) return;
      stage.appendChild(n);
    });
    document.body.prepend(stage);
    document.documentElement.classList.add('uc-player');
    fitSnaps(); mountSites();
    mountUI(); fit(); addEventListener('resize', fit);
  }
  // ---------- live site backdrop, brand logo and product photos (all from the real site) ----------
  //   <div class="uc-site" data-site="https://brand.com/page/"></div>      real page screenshot
  //   <img data-uc-logo="brand.com">                                       real brand logo
  //   <img data-uc-product="0"> + <span data-uc-pname="0">fallback</span>  real product photo + name
  // Captured by Microlink (WordPress mShots as backdrop fallback). Answers are cached in the viewer's
  // browser for 20 h so re-renders don't spend the service's daily quota.
  const ML = window.UC_SITE_API || 'https://api.microlink.io/?';
  const CLEAN = "(()=>{const H=innerHeight;document.querySelectorAll('body *').forEach(e=>{const s=getComputedStyle(e);if(s.position!=='fixed'&&s.position!=='sticky')return;const r=e.getBoundingClientRect();if(r.top>H*0.18||r.height>H*0.5)e.remove()})})()";
  const pendingAssets = [];
  const cacheGet = (k) => { try { const v = JSON.parse(localStorage.getItem('uc1:' + k)); if (v && Date.now() - v.t < 72e6) return v.d; } catch (e) {} return null; };
  const cacheSet = (k, d) => { try { localStorage.setItem('uc1:' + k, JSON.stringify({ t: Date.now(), d })); } catch (e) {} };
  const inflight = new Map();   // same request from several elements = one call (protects the daily quota)
  function mlJSON(params) {
    const hit = cacheGet(params); if (hit) return Promise.resolve(hit);
    if (inflight.has(params)) return inflight.get(params);
    const p = (async () => {
      const r = await fetch(ML + params); const j = await r.json();
      if (j.status !== 'success') throw new Error(j.code || 'microlink');
      cacheSet(params, j.data); return j.data;
    })();
    inflight.set(params, p); p.catch(() => inflight.delete(params)); return p;
  }
  const absUrl = (u) => new URL(/^https?:/.test(u) ? u : 'https://' + u).href;
  const loadImg = (img, src) => new Promise((res, rej) => { img.onload = () => res(img); img.onerror = rej; img.src = src; });
  function shotParams(url, mobile, clean) {
    const dev = mobile ? '&device=iPhone%2013' : '&viewport.width=1280&viewport.height=720&viewport.deviceScaleFactor=2';
    return `url=${encodeURIComponent(url)}&screenshot=true&meta=false${dev}` + (clean ? '&adblock=true&waitForTimeout=1500&scripts=' + encodeURIComponent(CLEAN) : '');
  }
  async function mountSite(el) {
    const img = document.createElement('img'); img.alt = '';
    const msg = document.createElement('div'); msg.className = 'uc-site-msg'; msg.textContent = T_.siteLoading;
    el.append(img, msg);
    const url = absUrl(el.dataset.site), mobile = SURF.name === 'mobile';
    const tries = [
      async () => (await mlJSON(shotParams(url, mobile, true))).screenshot.url,
      async () => (await mlJSON(shotParams(url, mobile, false))).screenshot.url,
      async () => ML + shotParams(url, mobile, true) + '&embed=screenshot.url',   // if JSON is blocked, let <img> load it
    ];
    for (const t of tries) { try { await loadImg(img, await t()); msg.remove(); return; } catch (e) {} }
    if (!mobile) {   // last resort: WordPress mShots (polls until the capture is ready)
      const m = `https://s.wordpress.com/mshots/v1/${encodeURIComponent(url)}?w=1280&h=720`;
      for (let i = 0; i < 8; i++) { try { await loadImg(img, m + '&r=' + i); if (img.naturalWidth >= 600) { msg.remove(); return; } } catch (e) { break; } await new Promise((r) => setTimeout(r, 3000)); }
    }
    img.style.display = 'none'; msg.remove();
    el.classList.add('uc-nosite'); el.innerHTML = `<div class="nb"><span class="lg"></span><i></i><i></i><i></i><i></i></div><div class="nh"></div><div class="ng"><i></i><i></i><i></i><i></i></div>`;
    el.querySelector('.lg').textContent = window.UC_BRANDNAME || url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
    note('warn', T_.siteFail, 'The screenshot service could not capture ' + url + '. Suggest another page of the same site (e.g. a category page); if that also fails, ask me for a screenshot.');
  }
  // Logos. Square icons (avatars, notification icons, launcher) come from the site's own app/fav icon via
  // Google's favicon service: it is the brand's real mark and never a footer badge. Wide logos (popup header)
  // use the logo the screenshot service finds on the page, unless it looks like a payment / trust badge.
  const APP_ICONS = {
    'whatsapp.com': ['https://upload.wikimedia.org/wikipedia/commons/6/6b/WhatsApp.svg', 'https://static.whatsapp.net/rsrc.php/v4/yz/r/ujTY9i_Jhs1.png'],
    'instagram.com': ['https://upload.wikimedia.org/wikipedia/commons/e/e7/Instagram_logo_2016.svg'],
    'gmail.com': ['https://upload.wikimedia.org/wikipedia/commons/7/7e/Gmail_icon_%282020%29.svg'],
    'messenger.com': ['https://upload.wikimedia.org/wikipedia/commons/b/be/Facebook_Messenger_logo_2020.svg'],
    'telegram.org': ['https://upload.wikimedia.org/wikipedia/commons/8/82/Telegram_logo.svg'],
  };
  const NOT_LOGO = /master|visa|troy|amex|paypal|iyzico|pay|etbis|ssl|secure|trust|cookie|badge|app-?store|google-?play|qr/i;
  const favicon = (host, sz) => `https://www.google.com/s2/favicons?domain=${new URL(host).hostname}&sz=${sz}`;
  async function tryImg(img, src, minW) { await loadImg(img, src); if (img.naturalWidth < (minW || 1)) throw new Error('too small'); }
  async function mountLogo(img, host) {
    const wide = img.classList.contains('sc-plogo') || img.hasAttribute('data-uc-logo-wide');
    const fromPage = async () => {
      const d = await mlJSON(`url=${encodeURIComponent(new URL(host).origin + '/')}&meta=true`);
      const u = d.logo && d.logo.url; if (!u || NOT_LOGO.test(u)) throw new Error('no logo');
      await tryImg(img, u, 16);
    };
    const hostname = new URL(host).hostname.replace(/^www\./, '');
    const ddg = () => tryImg(img, `https://icons.duckduckgo.com/ip3/${hostname}.ico`, 16);
    // Messaging / social apps: their official app icon (their websites only show a white logo, invisible on
    // a notification). Never the page logo for these.
    const app = APP_ICONS[hostname];
    const steps = app ? [...app.map((u) => () => tryImg(img, u, 16)), () => tryImg(img, favicon(host, 128), 32), ddg]
      : wide ? [fromPage, () => tryImg(img, favicon(host, 256), 64), ddg]
      : [() => tryImg(img, favicon(host, 256), 64), () => tryImg(img, favicon(host, 128), 48), ddg, fromPage, () => tryImg(img, favicon(host, 64), 16)];
    for (const step of steps) { try { await step(); return; } catch (e) {} }
    img.style.visibility = 'hidden';
  }
  // Product photos: every <img> with a real src + alt on the page, then keep the ones that look like
  // product shots (not icons, logos, payment badges or wide banners), paired with their alt text as name.
  const productLists = new Map();
  function productsOf(url) {
    if (productLists.has(url)) return productLists.get(url);
    const enc = encodeURIComponent, sel = enc('img[src^="http"][alt]:not([alt=""])');
    const BAD = /\.svg|logo|icon|sprite|payment|visa|master|etbis|qr|ssl|secure|trust|badge|flag|avatar|placeholder|loading|blank|pixel|app-?store|google-?play|footer|[_-](size)?\d{1,2}x\d{1,2}(?=[_.\-/?]|$)|[?&](w|width)=\d{1,2}(?!\d)/i;
    const BADNAME = /sepete ekle|add to (cart|bag)|^logo|club|cart|basket|sepet|etbis|kayıtlı|qr|güvenli|secure|ssl|app ?store|google play|apple|visa|mastercard/i;
    const abs = (u) => { try { return new URL(String(u).trim(), url).href; } catch (e) { return ''; } };
    const measure = (list, rMin, rMax, minW) => Promise.all(list.slice(0, 40).map((c) => new Promise((res) => {
      const im = new Image(); im.onload = () => { const r = im.naturalHeight / im.naturalWidth; res(im.naturalWidth >= minW && r >= rMin && r <= rMax ? c : null); };
      im.onerror = () => res(null); im.src = c.src;
    })));
    // Photos of the same kind (products, destinations…) share one image folder: keep the biggest group.
    const folder = (ok) => {
      const key = (u) => { try { const x = new URL(u); return x.host + '/' + x.pathname.split('/').filter(Boolean).slice(0, 1).join('/'); } catch (e) { return u; } };
      const groups = {}; ok.forEach((c) => { (groups[key(c.src)] = groups[key(c.src)] || []).push(c); });
      const top = Object.values(groups).sort((x, y) => y.length - x.length)[0];
      return top && top.length >= 3 ? top : ok;
    };
    const p = (async () => {
      // Render the page in a real browser (prerender), scroll it so lazy images load, and tag every visible photo
      // (current <img> source or CSS background) so it can be read back, even on sites built with JS.
      const SCAN = "(()=>{window.scrollTo(0,document.body.scrollHeight/2);setTimeout(()=>window.scrollTo(0,0),400);document.querySelectorAll('img').forEach(i=>{const u=i.currentSrc||i.src||i.getAttribute('data-src')||i.getAttribute('data-lazy-src');if(u&&!/^data:/.test(u))i.setAttribute('data-ucimg',u)});document.querySelectorAll('div,a,section,li,span,figure,picture').forEach(e=>{const b=getComputedStyle(e).backgroundImage;const m=b&&b.match(/url\\([\"']?([^\"')]+)/);if(m&&e.getBoundingClientRect().width>140&&!/^data:/.test(m[1]))e.setAttribute('data-ucimg',m[1])})})()";
      const LIGHT = `url=${enc(url)}&meta=false&data.src.selectorAll=${sel}&data.src.attr=src&data.alt.selectorAll=${sel}&data.alt.attr=alt`;
      const d = await mlJSON(`url=${enc(url)}&meta=true&prerender=true&waitForTimeout=2500&scripts=${enc(SCAN)}&data.src.selectorAll=${sel}&data.src.attr=src&data.alt.selectorAll=${sel}&data.alt.attr=alt`
        + `&data.tagged.selectorAll=${enc('[data-ucimg]')}&data.tagged.attr=data-ucimg`
        + `&data.any.selectorAll=img&data.any.attr=src&data.lazy.selectorAll=${enc('img[data-src]')}&data.lazy.attr=data-src`
        + `&data.srcset.selectorAll=${enc('img[srcset],source[srcset]')}&data.srcset.attr=srcset&data.bg.selectorAll=${enc('[style*="background-image"]')}&data.bg.attr=style`).catch(() => mlJSON(LIGHT));
      // pass 1: product images with alt text (names)
      const src = d.src || [], alt = d.alt || [], seen = new Set(), cands = [];
      const aligned = src.length === alt.length;   // if the service dropped values, names would be shifted: use photos only
      src.forEach((s0, i) => {
        const s = abs(s0), name = aligned ? String(alt[i] || '').replace(/\s+/g, ' ').trim() : '';
        if (!s || BAD.test(s) || seen.has(s) || (aligned && (!name || BADNAME.test(name)))) return;
        seen.add(s); cands.push({ src: s, name });
      });
      const names = new Set();
      let ok = (await measure(cands, 0.55, 1.9, 200)).filter((c) => c && (!c.name || (!names.has(c.name) && names.add(c.name))));
      ok = folder(ok);
      if (ok.length >= 3) return ok;
      // pass 2: sites whose cards have no alt, lazy images, srcsets or CSS backgrounds (travel, banks, telcos…):
      // any large photo on the page, landscape allowed, plus the page's share image.
      const pool = [...(d.tagged || []), ...(d.any || []), ...(d.lazy || []),
        ...(d.srcset || []).map((x) => String(x).split(',').map((p) => p.trim().split(/\s+/)[0]).pop()),
        ...(d.bg || []).map((x) => (String(x).match(/url\(["']?([^"')]+)/) || [])[1]),
        d.image && d.image.url].filter(Boolean).map(abs);
      const more = [];
      pool.forEach((s) => { if (!s || /^data:/.test(s) || BAD.test(s) || seen.has(s)) return; seen.add(s); more.push({ src: s, name: '' }); });
      const extra = folder((await measure(more, 0.4, 2.2, 260)).filter(Boolean));
      return [...ok, ...extra];
    })();
    productLists.set(url, p); return p;
  }
  function mountSites() {
    const site = document.querySelector('.uc-site[data-site]');
    document.querySelectorAll('.uc-site[data-site]').forEach((el) => {
      if (el.dataset.ucMounted) return; el.dataset.ucMounted = '1'; pendingAssets.push(mountSite(el));
    });
    document.querySelectorAll('img[data-uc-logo]').forEach((img) => {
      if (img.dataset.ucMounted) return; img.dataset.ucMounted = '1';
      let host; try { host = absUrl(img.dataset.ucLogo || (site && site.dataset.site) || ''); } catch (e) { return; }
      pendingAssets.push(mountLogo(img, host));
    });
    const pimgs = [...document.querySelectorAll('img[data-uc-product]')].filter((img) => !img.dataset.ucMounted && (img.dataset.ucMounted = '1'));
    if (pimgs.length) pendingAssets.push((async () => {
      const groups = new Map();
      pimgs.forEach((img) => { const from = (img.closest('[data-uc-products]') || {}).dataset?.ucProducts || (site && site.dataset.site); if (!from && !(window.UC_IMAGES && window.UC_IMAGES.length)) { img.classList.add('uc-noimg'); return; } if (from || window.UC_IMAGES) { const u = from ? absUrl(from) : '__images'; if (!groups.has(u)) groups.set(u, []); groups.get(u).push(img); } });
      let missing = 0;
      for (const [u, list] of groups) {
        let prods = []; if (window.UC_IMAGES && window.UC_IMAGES.length) prods = window.UC_IMAGES.map((src, i) => ({ src, name: (window.UC_PNAMES || [])[i] || '' })); else { try { prods = await productsOf(u); } catch (e) {} }
        await Promise.all(list.map(async (img) => {
          const p = prods[+img.dataset.ucProduct || 0]; if (!p) { missing++; img.classList.add('uc-noimg'); return; }
          if (/^data:image\/svg/.test(p.src)) img.classList.add('uc-tile');
          try { await loadImg(img, p.src); } catch (e) { missing++; img.classList.add('uc-noimg'); }
          if (p.name) document.querySelectorAll(`[data-uc-pname="${img.dataset.ucProduct}"]`).forEach((n) => { n.textContent = p.name; });
        }));
      }
      if (missing && missing >= pimgs.length) document.documentElement.classList.add('uc-noproducts');
      if (missing && missing >= pimgs.length) note('warn', T_.prodFail, 'Some product photos could not be taken from the page. Point the product cards at a category page of the site with data-uc-products="https://…", or ask me for a screenshot.');
    })());
  }

  // A bookmark snapshot captured at another window width is scaled to the surface width.
  function fitSnaps() {
    document.querySelectorAll('.snap[data-w]').forEach((el) => {
      const w = +el.dataset.w, k = SURF.w / w; if (!w || Math.abs(k - 1) < 0.005 || el.dataset.ucFit) return;
      el.dataset.ucFit = '1'; el.style.scale = k; el.style.transformOrigin = '0 0';
      const h = el.offsetHeight; el.style.marginBottom = (h * k - h) + 'px'; el.style.marginRight = (w * k - w) + 'px';
    });
  }
  function fit() {
    if (!stage) return;
    const barH = ui ? ui.offsetHeight : 52, pad = 14;
    const aw = innerWidth - pad * 2, ah = innerHeight - barH - pad * 2;
    const s = Math.max(0.05, Math.min(aw / SURF.w, ah / SURF.h, 2));
    const x = (innerWidth - SURF.w * s) / 2, y = pad + Math.max(0, (ah - SURF.h * s) / 2);
    stage.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  }

  // ---------- player ----------
  const HOLD = 0.8; // pause on the last frame before looping
  let playing = true, t0 = performance.now(), tNow = 0, scrubbing = false, busy = false, seekFailed = false;
  function safeSeek(t) {
    try { current.seek(t); } catch (e) { if (!seekFailed) { seekFailed = true; report(e.message || String(e)); } }
  }
  function fmt(t) { return t.toFixed(1).replace('.', T_.dec); }
  function syncUI() {
    if (!ui || !current) return; const D = current.duration;
    ui.querySelector('.time').textContent = fmt(Math.min(tNow, D)) + ' / ' + fmt(D) + ' ' + T_.sec;
    if (!scrubbing) ui.querySelector('input').value = Math.round((Math.min(tNow, D) / D) * 1000);
    ui.querySelector('.play').textContent = playing ? '❚❚' : '▶';
  }
  function loop(now) {
    if (current && playing && !busy && !scrubbing) {
      const D = current.duration; tNow = ((now - t0) / 1000) % (D + HOLD); safeSeek(Math.min(tNow, D)); syncUI();
    }
    requestAnimationFrame(loop);
  }
  function setPlaying(p) { playing = p; if (p) t0 = performance.now() - tNow * 1000; syncUI(); }

  function mountUI() {
    if (ui) return;
    const rec = (document.documentElement.dataset.format || 'gif').toLowerCase();
    ui = document.createElement('div'); ui.id = 'uc-ui';
    ui.innerHTML = '<div class="notes"></div><div class="bar">' +
      '<button class="play" title="' + T_.play + '">❚❚</button>' +
      '<input type="range" min="0" max="1000" value="0" aria-label="Time">' +
      '<span class="time"></span>' +
      '<div class="exp"><span>' + T_.download + '</span>' +
      ['gif', 'mp4', 'png'].map((k) => `<button data-k="${k}" class="${k === rec ? 'main' : ''}">${k.toUpperCase()}</button>`).join('') +
      '</div></div>';
    document.body.appendChild(ui);
    ui.querySelector('.play').onclick = () => setPlaying(!playing);
    const r = ui.querySelector('input');
    r.oninput = () => { if (!current) return; scrubbing = true; playing = false; tNow = (r.value / 1000) * current.duration; safeSeek(tNow); syncUI(); };
    r.onchange = () => { scrubbing = false; };
    ui.querySelectorAll('[data-k]').forEach((b) => (b.onclick = () => doExport(b.dataset.k)));
    pending.splice(0).forEach((a) => note(...a));
    requestAnimationFrame(loop);
  }

  // ---------- checks after load ----------
  addEventListener('load', () => setTimeout(() => {
    if (RAW) return;
    if (!stage) mountStage();
    mountSites();   // pick up logo / product slots that page scripts cloned after start
    if (!current) report(T_.noTimeline);
    const bad = [...document.querySelectorAll('#uc-stage img')].filter((i) => !i.closest('.uc-site') && !i.hasAttribute('data-uc-logo') && i.getAttribute('src') && i.complete && i.naturalWidth === 0).map((i) => i.getAttribute('src'));
    if (bad.length) note('warn', bad.length + T_.badImgs,
      'These image URLs do not load. Replace them with other real image URLs from the brand data (never invent URLs): ' + bad.join(' , '));
  }, 1200));

  // ---------- export ----------
  function loadExporter() {
    if (window.UCExport) return Promise.resolve(window.UCExport);
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = BASE + 'uc-export.js';
      s.onload = () => (window.UCExport ? res(window.UCExport) : rej(new Error('uc-export.js is empty')));
      s.onerror = () => rej(new Error('uc-export.js could not be loaded (' + s.src + ')'));
      document.head.appendChild(s);
    });
  }
  function slug() {
    const d = document.documentElement.dataset.name || document.title || 'use-case';
    return d.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'use-case';
  }
  function modal(html) {
    let m = document.getElementById('uc-modal'); if (m) m.remove();
    m = document.createElement('div'); m.id = 'uc-modal'; m.innerHTML = '<div class="box">' + html + '</div>'; document.body.appendChild(m); return m;
  }
  async function doExport(kind) {
    if (busy || !current) return;
    busy = true; const wasPlaying = playing; let cancelled = false;
    const label = kind.toUpperCase();
    const m = modal(`<h3>${label} ${T_.making}</h3><p class="st">${T_.preparing}</p><div class="track"><b></b></div>` +
      `<p>${T_.keepOpen}</p><div class="row"><button class="cancel">${T_.cancel}</button></div>`);
    m.querySelector('.cancel').onclick = () => { cancelled = true; };
    const prog = (p, txt) => { m.querySelector('.track b').style.width = Math.round(p * 100) + '%'; if (txt) m.querySelector('.st').textContent = txt; };
    try {
      prog(0.02, T_.images); await Promise.allSettled(pendingAssets);
      const X = await loadExporter();
      const d = document.documentElement.dataset;
      const res = await X.run(kind, {
        stage, W: SURF.w, H: SURF.h, surface: SURF.name, duration: current.duration,
        seek: (t) => current.seek(t), keyTime: d.key !== undefined ? +d.key : Math.max(0, current.duration - 0.3),
        onProgress: prog, cancelled: () => cancelled,
      });
      if (!res) { m.remove(); return; }
      const url = URL.createObjectURL(res.blob), name = slug() + '.' + res.ext, mb = (res.blob.size / 1048576).toFixed(1).replace('.', T_.dec);
      const media = kind === 'mp4' ? `<video src="${url}" controls autoplay loop muted playsinline></video>` : `<img src="${url}" alt="">`;
      const miss = res.missing && res.missing.length ? `<p style="color:#8a5a00;margin-top:8px">${res.missing.length} ${T_.missing}</p>` : '';
      const r = modal(`<h3>${label} ${T_.ready} · ${mb} MB</h3><p>${T_.hint}</p>${miss}` +
        `<div class="prev">${media}</div><div class="row"><button class="close">${T_.close}</button><a class="dl" href="${url}" download="${name}">${T_.download}</a></div>`);
      r.querySelector('.close').onclick = () => r.remove();
      try { r.querySelector('a.dl').click(); } catch (e) {}
    } catch (e) {
      const r = modal(`<h3>${label} ${T_.failed}</h3><p>${String(e && e.message || e)}</p><div class="row"><button class="close">${T_.close}</button></div>`);
      r.querySelector('.close').onclick = () => r.remove();
    } finally {
      busy = false; setPlaying(wasPlaying);
    }
  }

  window.UC = {
    timeline(opts) { mountStage(); mountPointer(); current = new Timeline(opts); window.__UC_DURATION = current.duration; return current; },
    seek(t) { if (current) current.seek(t); },
    get duration() { return current ? current.duration : 0; },
    play() { setPlaying(true); }, pause() { setPlaying(false); },
    export: (kind) => doExport(kind || 'gif'),
    version: '9',
    ease, clamp, lerp,
  };
})();

/* ================= SCENES: ready-made, tested use cases =================
 * The Gem only fills in a small config; layout, motion and timing are fixed here, so every run of the
 * same use case looks the same and nothing overlaps.
 *
 *   UC.scene({ type: 'whatsapp', site: 'https://brand.com/category/', brand: { name: 'Brand', color: '#111' },
 *              lang: 'tr', customer: 'Ayşe', coupon: 'BRAND10', discount: '%10', ...texts });
 *
 * Types: whatsapp · popup · wheel · push · agent. Every text has a default (Turkish for lang 'tr',
 * English otherwise); pass texts in the site's language for any other language.
 */
(function () {
  const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const STATUS = '<div class="uc-status"><span>9:41</span><span class="icons"><span class="bars"><i></i><i></i><i></i><i></i></span><span class="batt"><b></b></span></span></div>';

  const TXT = {
    tr: {
      now: 'şimdi', today: 'Bugün', business: 'İşletme hesabı', meta: 'Bu işletme, bu sohbeti yönetmek için Meta\'nın güvenli bir hizmetini kullanıyor.',
      wa: { notify: (c) => `${c}, sepetindeki ürün seni bekliyor 🛍️`, greeting: (c, b) => `Merhaba ${c}! 👋 ${b}'dan sana özel bir hatırlatma var.`,
        productTitle: 'Sepetindeki ürün tükenmeden 🛍️', productText: (d, k) => `Siparişini şimdi tamamla, ${d} indirim kodun hazır: *${k}*`,
        cta: '🛒 Sepete Git', cta2: 'Soru sor', sheetTitle: 'İndirimin sepette! 🎉', sheetText: (d, k) => `${k} koduyla ${d} indirim sepetine uygulandı.`, sheetCta: 'Siparişi Tamamla' },
      popup: { kicker: 'GİTMEDEN ÖNCE', title: (d) => `${d} indirim seni bekliyor`, text: 'Sepetindeki ürünler için bugüne özel indirim kodun hazır.',
        cta: 'Kodu Göster', copy: 'Kopyala', done: 'Kopyalandı ✓', toast: (k) => `${k} kodun sepette otomatik uygulanacak`, close: 'Hayır, teşekkürler' },
      wheel: { kicker: 'SADECE BUGÜN', title: 'Çarkı çevir, indirimini kap!', text: 'Sana özel sürprizler seni bekliyor.', spin: 'Çarkı Çevir',
        segments: ['%10', 'KARGO', '%15', 'HEDİYE', '%20', 'TEKRAR', '%5', '%25'], win: 2, resultKicker: 'TEBRİKLER! 🎉', resultTitle: 'Sepette ekstra',
        resultText: 'indirim kazandın! 24 saat geçerli.', copy: 'Kopyala', done: 'Kopyalandı ✓', cta: 'Alışverişe Başla', sticky: 'indirimin sepette otomatik uygulanacak' },
      push: { title: (c) => `${c}, beğendiğin ürün seni bekliyor`, text: 'Stoklar tükenmeden göz at.', cta: 'Hemen Gör', cta2: 'Kapat', site: 'şimdi',
        landTitle: 'Beğendiğin ürün', landText: 'Tekrar baktığın için teşekkürler, sepete eklemeye hazır.', landCta: 'Sepete Ekle', landDone: '✓ Sepete eklendi' },
      agent: { title: 'Alışveriş Asistanı', sub: 'Genellikle anında yanıt verir', nudge: 'Merhaba 👋 Aradığını bulmana yardım edeyim mi?',
        greeting: (b) => `Merhaba! Ben ${b} asistanıyım. Size nasıl yardımcı olabilirim?`, quick: ['Ürün önerisi', 'Kombin fikri', 'Sipariş takibi'],
        question: 'Bu sezon için şık ve rahat bir şeyler arıyorum', answer: 'Harika seçim! Bu sezon en çok beğenilenlerden birkaçını seçtim 👇',
        cardCta: 'Sepete Ekle', added: '✓ Eklendi', confirm: 'Sepetinize eklendi! 🎉 Ödemeye geçmek ister misiniz?', final: ['Ödemeye Geç', 'Alışverişe Devam'],
        placeholder: 'Mesajınızı yazın...' },
    },
    en: {
      now: 'now', today: 'Today', business: 'Business account', meta: 'This business uses a secure service from Meta to manage this chat.',
      wa: { notify: (c) => `${c}, the item in your cart is waiting 🛍️`, greeting: (c, b) => `Hi ${c}! 👋 A quick reminder from ${b}.`,
        productTitle: 'Your pick is almost gone 🛍️', productText: (d, k) => `Complete your order now, your ${d} code is ready: *${k}*`,
        cta: '🛒 Go to cart', cta2: 'Ask a question', sheetTitle: 'Your discount is in the cart! 🎉', sheetText: (d, k) => `${k} applied: ${d} off your order.`, sheetCta: 'Complete order' },
      popup: { kicker: 'BEFORE YOU GO', title: (d) => `${d} off is waiting for you`, text: 'Your code for the items in your cart is ready, today only.',
        cta: 'Show my code', copy: 'Copy', done: 'Copied ✓', toast: (k) => `${k} will be applied at checkout`, close: 'No, thanks' },
      wheel: { kicker: 'TODAY ONLY', title: 'Spin the wheel, win a discount!', text: 'A surprise is waiting for you.', spin: 'Spin',
        segments: ['10%', 'FREE SHIP', '15%', 'GIFT', '20%', 'TRY AGAIN', '5%', '25%'], win: 2, resultKicker: 'CONGRATS! 🎉', resultTitle: 'You won an extra',
        resultText: 'discount, valid for 24 hours.', copy: 'Copy', done: 'Copied ✓', cta: 'Start shopping', sticky: 'will be applied at checkout' },
      push: { title: (c) => `${c}, your favourite is waiting`, text: 'Take a look before it sells out.', cta: 'View now', cta2: 'Close', site: 'now',
        landTitle: 'Your favourite', landText: 'Welcome back, it is ready to add to your cart.', landCta: 'Add to cart', landDone: '✓ Added to cart' },
      agent: { title: 'Shopping Assistant', sub: 'Usually replies instantly', nudge: 'Hi 👋 Can I help you find something?',
        greeting: (b) => `Hi! I'm the ${b} assistant. How can I help?`, quick: ['Recommendations', 'Outfit ideas', 'Order status'],
        question: 'I\'m looking for something stylish and comfortable', answer: 'Great choice! Here are a few of this season\'s favourites 👇',
        cardCta: 'Add to cart', added: '✓ Added', confirm: 'Added to your cart! 🎉 Ready to check out?', final: ['Checkout', 'Keep shopping'], placeholder: 'Type a message...' },
    },
  };

  // Public image links the user gives (Google Drive share links are turned into direct image links)
  const imgUrl = (u) => { u = String(u || '').trim(); const m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/); return m ? `https://drive.google.com/thumbnail?id=${m[1]}&sz=w1600` : u; };
  function setup(cfg, forceSurface) {
    const imgs = Array.isArray(cfg.images) ? cfg.images : cfg.images ? String(cfg.images).split('|') : [];
    if (imgs.length) window.UC_IMAGES = imgs.map(imgUrl).filter(Boolean);
    ['emailImg', 'whatsappImg', 'pushImg', 'adImg', 'heroImg'].forEach((k) => { if (cfg[k]) cfg[k] = imgUrl(cfg[k]); });
    const root = document.documentElement;
    const surface = forceSurface || (cfg.surface === 'mobile' ? 'mobile' : cfg.surface === 'web' ? 'web' : (root.dataset.surface === 'mobile' ? 'mobile' : 'web'));
    root.dataset.surface = surface;
    if (cfg.lang) root.lang = cfg.lang;
    // Demo brand Posh: retail-type industries use the real Posh store, all others get an industry demo store
    const RETAILISH = /clothing|fashion|footwear|shoe|department|retail|ecommerce|marketplace|electronic|jewel|accessor|beauty|cosmetic|furniture|homedecor|apparel/;
    // A placeholder brand ("Brand", "Partner", no brand at all) with no website becomes Insider One's demo brand Posh,
    // so the background is a real store instead of an empty skeleton.
    const GENERIC = /^(the\s+)?(brand|brand\s*name|partner|your\s*brand|client|customer|company|store|retailer|marka|firma|demo|example|x|n\/a)?$/i;
    if (!cfg.site && !(cfg.brand && cfg.brand.domain) && GENERIC.test(String((cfg.brand && cfg.brand.name) || '').trim())) {
      cfg.brand = Object.assign({}, cfg.brand || {}, { name: 'Posh', domain: 'poshstreet.shop' });
      if (!cfg.brand.color || /^#?(111111|000000)$/i.test(cfg.brand.color)) cfg.brand.color = '#10296E';
    }
    const isPosh = /posh/i.test(String((cfg.brand && (cfg.brand.domain || cfg.brand.name)) || ''));
    const poshGuess = isPosh && !cfg.industry && !demoIndustry([cfg.title, cfg.sub].filter(Boolean).join(' '));
    const site = cfg.site || (isPosh && ((cfg.industry && RETAILISH.test(String(cfg.industry).toLowerCase().replace(/[^a-z]/g, ''))) || poshGuess) ? 'https://poshstreet.shop/' : '');
    let domain = (cfg.brand && cfg.brand.domain) || '';
    try { domain = domain || new URL(site).hostname.replace(/^www\./, ''); } catch (e) {}
    const name = (cfg.brand && cfg.brand.name) || (domain.split('.')[0] || 'Brand').replace(/^./, (c) => c.toUpperCase());
    root.dataset.name = root.dataset.name || `${domain.split('.')[0]}-${cfg.type}-${surface}`;
    root.dataset.format = cfg.format || (cfg.type === 'journey' || cfg.type === 'architect' ? 'mp4' : (root.dataset.format || 'gif'));
    const color = (cfg.brand && cfg.brand.color) || '#111111', ink = (cfg.brand && cfg.brand.ink) || '#ffffff';
    root.style.setProperty('--brand', color); root.style.setProperty('--brand-ink', ink); root.style.setProperty('--accent', (cfg.brand && cfg.brand.accent) || color);
    root.style.setProperty('--chat', color); root.style.setProperty('--chat-ink', ink);
    let scr = document.querySelector('.uc-screen');
    if (!scr) { scr = document.createElement('div'); scr.className = 'uc-screen'; document.body.prepend(scr); }
    scr.innerHTML = '';
    if (cfg.products) scr.dataset.ucProducts = cfg.products;
    if (surface === 'mobile') scr.append(h(STATUS));
    const TR_ = /^tr/i.test(cfg.lang || '');
    if (site) scr.append(h(`<div class="uc-site" data-site="${esc(site)}"></div>`));
    else if (demoIndustry(cfg.industry || [name, cfg.title, cfg.sub].filter(Boolean).join(' '))) scr.append(h(demoStore(demoIndustry(cfg.industry || [name, cfg.title, cfg.sub].filter(Boolean).join(' ')), cfg, name, domain, TR_)));
    else scr.append(h(`<div class="uc-nosite"><div class="nb"><span class="lg">${esc(name)}</span><i></i><i></i><i></i><i></i></div><div class="nh"></div><div class="ng"><i></i><i></i><i></i><i></i></div></div>`));
    window.UC_BRANDNAME = name; window.UC_DOMAIN = domain;
    const L = /^tr/i.test(cfg.lang || root.lang || '') ? TXT.tr : TXT.en;
    const noOffer = /^(none|no|-|0)?$/i.test(String(cfg.coupon == null ? 'x' : cfg.coupon).trim()) && cfg.coupon != null || String(cfg.discount) === '0';
    const NO = noOfferText(L === TXT.tr);
    const pick = (key, sub, ...args) => { const v = cfg[key]; if (v != null && v !== '') return v; if (noOffer && NO[key] && (sub === 'popup' || sub === 'wa' || !/^(title|kicker|text|cta|done|toast)$/.test(key))) return NO[key]; const d = L[sub][key]; return typeof d === 'function' ? d(...args) : d; };
    applyTheme(cfg.theme, scr);
    return { scr, surface, mobile: surface === 'mobile', domain, name, L, pick, noOffer, NO, customer: cfg.customer || (L === TXT.tr ? 'Ayşe' : 'Emma'),
      coupon: cfg.coupon || (name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) + '10'), discount: cfg.discount || (L === TXT.tr ? '%10' : '10%') };
  }
  // ---------- Industry demo stores (for the demo brand, e.g. Posh, when the use case is not fashion) ----------
  // Free-to-use stock photos (Pexels / Pixabay licences) or drawn cards; every scene takes its "products" from here.
  const PX = (id, w = 800) => `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=${w}`;
  const cardSvg = (a, b, label, tier) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><rect width="600" height="600" fill="#f3f4f7"/><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><g transform="rotate(-8 300 300)"><rect x="90" y="170" width="420" height="265" rx="26" fill="url(#g)"/><rect x="128" y="250" width="64" height="48" rx="8" fill="#e8c76a"/><text x="128" y="215" font-family="Arial" font-weight="700" font-size="28" fill="#fff">${label}</text><text x="128" y="395" font-family="Arial" font-size="22" letter-spacing="4" fill="rgba(255,255,255,.85)">•••• 4021</text><text x="470" y="395" text-anchor="end" font-family="Arial" font-weight="700" font-size="22" fill="#fff">${tier}</text></g></svg>`);
  // Drawn tiles for industries whose "products" are plans, policies, tickets, courses…: brand-neutral, no photo needed.
  const xs = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tile = (c1, c2, icon, big, small, dark) => (big = xs(big), small = xs(small), 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><circle cx="500" cy="110" r="190" fill="rgba(255,255,255,.10)"/><circle cx="80" cy="560" r="160" fill="rgba(255,255,255,.08)"/><text x="58" y="270" font-size="112" font-family="Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif">${icon}</text><text x="60" y="380" font-family="Arial,Helvetica,sans-serif" font-weight="800" font-size="${big.length > 9 ? 56 : 72}" fill="${dark ? '#1b1b1f' : '#fff'}">${big}</text><text x="62" y="430" font-family="Arial,Helvetica,sans-serif" font-size="30" fill="${dark ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.88)'}">${small}</text></svg>`));
  const T2 = (en, tr) => ({ en, tr: tr || en });
  const DRAWN = {
    insurance: { nav: T2(['Car', 'Home', 'Health', 'Travel', 'Claims'], ['Kasko', 'Konut', 'Sağlık', 'Seyahat', 'Hasar']), emoji: '🛡️',
      hero: T2(['Cover that fits your life', 'Get a quote in 2 minutes, change any time.', 'Get a quote'], ['Hayatına uygun güvence', '2 dakikada teklif al, istediğin zaman değiştir.', 'Teklif al']), row: T2('Popular plans', 'Popüler poliçeler'),
      items: [[['#1f4e9c', '#3d7be0', '🚗', 'Car', 'Full cover'], T2('Car Insurance', 'Kasko')], [['#0f7b6c', '#2fbfa6', '🏠', 'Home', 'Fire & theft'], T2('Home Insurance', 'Konut Sigortası')], [['#a3263d', '#e05570', '❤️', 'Health', 'Family plan'], T2('Health Insurance', 'Sağlık Sigortası')],
        [['#5b3cc4', '#8f72f0', '✈️', 'Travel', 'Worldwide'], T2('Travel Insurance', 'Seyahat Sigortası')], [['#9a6a12', '#e0a93b', '🐶', 'Pet', 'Vet cover'], T2('Pet Insurance', 'Evcil Hayvan Sigortası')], [['#36454f', '#6b7d8a', '📱', 'Device', 'Screen & theft'], T2('Device Insurance', 'Cihaz Sigortası')]],
      vocab: T2({ add: 'Get a quote', added: '✓ Quote ready', toast: 'Your quote is ready', landCta: 'Get my quote', landDone: '✓ Quote ready', cta: 'Get a quote', cardCta: 'Get a quote', landText: 'Your personalised price is one step away.' },
        { add: 'Teklif al', added: '✓ Teklif hazır', toast: 'Teklifin hazır', landCta: 'Teklifimi al', landDone: '✓ Teklif hazır', cta: 'Teklif al', cardCta: 'Teklif al', landText: 'Sana özel fiyatın bir adım uzakta.' }) },
    telco: { nav: T2(['Mobile', 'Home Internet', 'TV', 'Devices', 'Offers'], ['Mobil', 'Ev İnterneti', 'TV', 'Cihazlar', 'Kampanyalar']), emoji: '📶',
      hero: T2(['More data, same price', '5G plans with unlimited calls.', 'See plans'], ['Aynı fiyata daha fazla internet', 'Sınırsız konuşmalı 5G tarifeler.', 'Tarifeleri gör']), row: T2('Plans for you', 'Sana uygun tarifeler'),
      items: [[['#5b2bd1', '#8d63ff', '📶', '20 GB', '5G · Unlimited calls'], T2('Smart 20', 'Akıllı 20')], [['#c2185b', '#f0508e', '🚀', '50 GB', '5G · Unlimited calls'], T2('Smart 50', 'Akıllı 50')], [['#0b6e99', '#24a8d8', '♾️', 'Unlimited', '5G · Family sharing'], T2('Unlimited', 'Sınırsız')],
        [['#1d1d27', '#4a4a5e', '🏠', '1000 Mbps', 'Fibre home internet'], T2('Fibre 1000', 'Fiber 1000')], [['#0f7b4b', '#2fbf7a', '🌍', '10 GB', 'Roaming pack'], T2('Travel Pack', 'Yurt Dışı Paketi')], [['#a85a00', '#f0961f', '📺', '120+', 'TV channels'], T2('TV Plus', 'TV Plus')]],
      vocab: T2({ add: 'Choose plan', added: '✓ Chosen', toast: 'Plan added to your basket', landCta: 'Switch to this plan', landDone: '✓ Plan selected', cta: 'See plans', cardCta: 'Choose plan', landText: 'Keep your number, switch in minutes.' },
        { add: 'Tarifeyi seç', added: '✓ Seçildi', toast: 'Tarife sepetine eklendi', landCta: 'Bu tarifeye geç', landDone: '✓ Tarife seçildi', cta: 'Tarifeleri gör', cardCta: 'Tarifeyi seç', landText: 'Numaranı koru, dakikalar içinde geç.' }) },
    giftcards: { nav: T2(['Birthday', 'Thank you', 'Holidays', 'Business', 'Balance'], ['Doğum günü', 'Teşekkür', 'Bayram & Yılbaşı', 'Kurumsal', 'Bakiye sorgula']), emoji: '🎁',
      hero: T2(['The gift they really want', 'Send a digital gift card in seconds.', 'Send a gift card'], ['Gerçekten istedikleri hediye', 'Saniyeler içinde dijital hediye kartı gönder.', 'Hediye kartı gönder']), row: T2('Gift cards', 'Hediye kartları'),
      items: [[['#e0476b', '#ff8fa3', '🎂', '€25', 'Happy birthday'], T2('Birthday Card', 'Doğum Günü Kartı')], [['#1f6f5c', '#3cbf9c', '🙏', '€50', 'Thank you'], T2('Thank You Card', 'Teşekkür Kartı')], [['#b02a2a', '#e86b4a', '🎄', '€100', 'Season’s greetings'], T2('Holiday Card', 'Yılbaşı Kartı')],
        [['#2d2d6b', '#5a5ad6', '💼', '€200', 'For your team'], T2('Business Card', 'Kurumsal Kart')], [['#8a5a00', '#e0b040', '✨', '€75', 'Just because'], T2('Surprise Card', 'Sürpriz Kart')], [['#3a3a3a', '#7a7a7a', '🎓', '€40', 'Congrats, grad!'], T2('Graduation Card', 'Mezuniyet Kartı')]],
      vocab: T2({ add: 'Send', added: '✓ Sent', toast: 'Gift card sent', landCta: 'Send this card', landDone: '✓ Gift card sent', cta: 'Send a gift card', cardCta: 'Send', landText: 'Delivered by email or SMS, instantly.' },
        { add: 'Gönder', added: '✓ Gönderildi', toast: 'Hediye kartı gönderildi', landCta: 'Bu kartı gönder', landDone: '✓ Hediye kartı gönderildi', cta: 'Hediye kartı gönder', cardCta: 'Gönder', landText: 'E-posta ya da SMS ile anında teslim.' }) },
    betting: { nav: T2(['Football', 'Basketball', 'Tennis', 'Live', 'Promotions'], ['Futbol', 'Basketbol', 'Tenis', 'Canlı', 'Promosyonlar']), emoji: '⚽',
      hero: T2(['Match day is here', 'Boosted odds on tonight’s games.', 'See matches'], ['Maç günü geldi', 'Bu akşamın maçlarında yükseltilmiş oranlar.', 'Maçları gör']), row: T2('Top matches', 'Öne çıkan maçlar'),
      items: [[['#0f5132', '#1f8a55', '⚽', 'Lions v Eagles', '1.85 · 3.40 · 4.10'], T2('Lions vs Eagles', 'Lions - Eagles')], [['#7a2e00', '#d4561c', '🏀', 'Comets v Bulls', '1.62 · — · 2.30'], T2('Comets vs Bulls', 'Comets - Bulls')], [['#1d3b8b', '#3f6fe0', '🎾', 'Rossi v Kane', '2.05 · — · 1.75'], T2('Rossi vs Kane', 'Rossi - Kane')],
        [['#4b1d6b', '#8a3fd6', '⚡', 'Live 67′', 'Wolves 1 - 1 Sharks'], T2('Live now', 'Canlı')], [['#00585c', '#14a3a8', '🚀', 'Boost 3.50', 'was 2.80'], T2('Odds boost', 'Oran artırımı')], [['#3a3a3a', '#6e6e6e', '🏆', 'Cup final', 'Outright winner'], T2('Cup final', 'Kupa finali')]],
      vocab: T2({ add: 'Add to slip', added: '✓ Added', toast: 'Added to your bet slip', landCta: 'Add to bet slip', landDone: '✓ Added to slip', cta: 'See matches', cardCta: 'Add to slip', landText: 'Boosted odds end at kick-off. Please play responsibly.' },
        { add: 'Kupona ekle', added: '✓ Eklendi', toast: 'Kuponuna eklendi', landCta: 'Kupona ekle', landDone: '✓ Kupona eklendi', cta: 'Maçları gör', cardCta: 'Kupona ekle', landText: 'Yükseltilmiş oranlar maç başında biter. Lütfen sorumlu oyna.' }) },
    lottery: { nav: T2(['Lotto', 'Scratch cards', 'Results', 'Syndicates', 'My tickets'], ['Loto', 'Kazı kazan', 'Sonuçlar', 'Ortak oyna', 'Biletlerim']), emoji: '🎟️',
      hero: T2(['This week’s jackpot', 'Pick your numbers before Saturday’s draw.', 'Play now'], ['Bu haftanın büyük ikramiyesi', 'Cumartesi çekilişinden önce numaralarını seç.', 'Hemen oyna']), row: T2('Games', 'Oyunlar'),
      items: [[['#0b3c8c', '#2f6fe0', '🎱', 'Lotto', 'Draw: Saturday'], T2('Lotto', 'Loto')], [['#8a1c7c', '#d64fbe', '✨', 'Scratch', 'Instant win'], T2('Scratch card', 'Kazı kazan')], [['#a85a00', '#f0a31f', '💰', 'Jackpot', 'Rolls over again'], T2('Jackpot', 'Büyük ikramiye')],
        [['#0f6b5c', '#2fbf9c', '👥', 'Syndicate', 'Play together'], T2('Syndicate', 'Ortak bilet')], [['#3a2a7a', '#6a52d6', '🍀', 'Lucky 5', 'Daily draw'], T2('Lucky 5', 'Şanslı 5')], [['#5a5a5a', '#8a8a8a', '📋', 'Results', 'Last draw'], T2('Results', 'Sonuçlar')]],
      vocab: T2({ add: 'Play', added: '✓ Ticket ready', toast: 'Ticket added to your basket', landCta: 'Play now', landDone: '✓ Ticket ready', cta: 'Play now', cardCta: 'Play', landText: 'Draw closes Saturday 19:00. Please play responsibly.' },
        { add: 'Oyna', added: '✓ Bilet hazır', toast: 'Bilet sepetine eklendi', landCta: 'Hemen oyna', landDone: '✓ Bilet hazır', cta: 'Hemen oyna', cardCta: 'Oyna', landText: 'Çekiliş cumartesi 19:00’da kapanır. Lütfen sorumlu oyna.' }) },
    gaming: { nav: T2(['Store', 'New', 'Top sellers', 'Free to play', 'Library'], ['Mağaza', 'Yeni', 'Çok satanlar', 'Ücretsiz', 'Kütüphane']), emoji: '🎮',
      hero: T2(['Season 5 is live', 'New maps, new rewards, double XP weekend.', 'Play now'], ['5. sezon başladı', 'Yeni haritalar, yeni ödüller, çift XP hafta sonu.', 'Hemen oyna']), row: T2('Trending games', 'Trend oyunlar'),
      items: [[['#1a1446', '#5a3fd6', '🚀', 'Star Drift', 'Space racing'], T2('Star Drift')], [['#3d0f0f', '#c0392b', '🐉', 'Ember Saga', 'Fantasy RPG'], T2('Ember Saga')], [['#0b3d2e', '#1f9e6e', '🏰', 'Kingdom Rise', 'Strategy'], T2('Kingdom Rise')],
        [['#1d1d27', '#555570', '🧟', 'Night Shift', 'Survival'], T2('Night Shift')], [['#5a2a00', '#e07a1f', '🏎️', 'Turbo Lap', 'Racing'], T2('Turbo Lap')], [['#14396b', '#2f8ae0', '🧩', 'Block Party', 'Puzzle'], T2('Block Party')]],
      vocab: T2({ add: 'Get', added: '✓ In library', toast: 'Added to your library', landCta: 'Claim reward', landDone: '✓ Reward claimed', cta: 'Play now', cardCta: 'Get', landText: 'Your season rewards are waiting.' },
        { add: 'Al', added: '✓ Kütüphanede', toast: 'Kütüphanene eklendi', landCta: 'Ödülü al', landDone: '✓ Ödül alındı', cta: 'Hemen oyna', cardCta: 'Al', landText: 'Sezon ödüllerin seni bekliyor.' }) },
    education: { nav: T2(['Courses', 'Certificates', 'Degrees', 'For teams', 'My learning'], ['Kurslar', 'Sertifikalar', 'Programlar', 'Kurumsal', 'Öğrenmelerim']), emoji: '🎓',
      hero: T2(['Learn the skills that move you forward', 'Courses from industry experts, at your pace.', 'Explore courses'], ['Seni ileri taşıyacak becerileri öğren', 'Uzmanlardan, kendi hızında kurslar.', 'Kursları keşfet']), row: T2('Popular courses', 'Popüler kurslar'),
      items: [[['#14396b', '#2f7be0', '📊', 'Data Science', '12 weeks · Beginner'], T2('Data Science 101', 'Veri Bilimine Giriş')], [['#5a1f6b', '#a24fd6', '🎨', 'UX Design', '8 weeks · All levels'], T2('UX Design', 'UX Tasarım')], [['#0f6b4b', '#2fbf7a', '💻', 'Python', '6 weeks · Beginner'], T2('Python Basics', 'Python Temelleri')],
        [['#8a3a00', '#e0761f', '📈', 'Marketing', '4 weeks · Pro'], T2('Digital Marketing', 'Dijital Pazarlama')], [['#3a3a3a', '#6e6e6e', '🗣️', 'English', 'B2 · Speaking'], T2('Business English', 'İş İngilizcesi')], [['#00585c', '#14a3a8', '🤖', 'AI Basics', '3 weeks · Intro'], T2('AI for Everyone', 'Herkes için Yapay Zeka')]],
      vocab: T2({ add: 'Enrol', added: '✓ Enrolled', toast: 'You’re enrolled', landCta: 'Continue learning', landDone: '✓ Lesson unlocked', cta: 'Explore courses', cardCta: 'Enrol', landText: 'Pick up right where you left off.' },
        { add: 'Kaydol', added: '✓ Kaydoldun', toast: 'Kursa kaydoldun', landCta: 'Öğrenmeye devam et', landDone: '✓ Ders açıldı', cta: 'Kursları keşfet', cardCta: 'Kaydol', landText: 'Kaldığın yerden devam et.' }) },
    jobs: { nav: T2(['Find jobs', 'Companies', 'Salaries', 'CV builder', 'Saved'], ['İş ara', 'Şirketler', 'Maaşlar', 'CV oluştur', 'Kaydedilenler']), emoji: '💼',
      hero: T2(['Your next role is here', '12,000+ open positions, updated daily.', 'Search jobs'], ['Sıradaki işin burada', '12.000+ açık pozisyon, her gün güncel.', 'İş ara']), row: T2('Jobs for you', 'Sana uygun ilanlar'),
      items: [[['#14396b', '#2f7be0', '🧑‍💻', 'Frontend Dev', 'Remote · Full-time'], T2('Frontend Developer', 'Frontend Geliştirici')], [['#5a1f6b', '#a24fd6', '🎨', 'Product Designer', 'Hybrid · Full-time'], T2('Product Designer', 'Ürün Tasarımcısı')], [['#0f6b4b', '#2fbf7a', '📈', 'Growth Lead', 'On-site · Senior'], T2('Growth Lead', 'Büyüme Lideri')],
        [['#8a3a00', '#e0761f', '🛠️', 'Field Engineer', 'Full-time'], T2('Field Engineer', 'Saha Mühendisi')], [['#3a3a3a', '#6e6e6e', '📊', 'Data Analyst', 'Remote · Mid'], T2('Data Analyst', 'Veri Analisti')], [['#00585c', '#14a3a8', '🤝', 'Account Manager', 'Hybrid'], T2('Account Manager', 'Müşteri Yöneticisi')]],
      vocab: T2({ add: 'Apply', added: '✓ Applied', toast: 'Application sent', landCta: 'Apply in 1 click', landDone: '✓ Application sent', cta: 'Search jobs', cardCta: 'Apply', landText: 'Your profile matches 92% of the requirements.' },
        { add: 'Başvur', added: '✓ Başvuruldu', toast: 'Başvurun gönderildi', landCta: 'Tek tıkla başvur', landDone: '✓ Başvuru gönderildi', cta: 'İş ara', cardCta: 'Başvur', landText: 'Profilin aranan niteliklerin çoğuyla eşleşiyor.' }) },
    health: { nav: T2(['Doctors', 'Check-ups', 'Online visit', 'Pharmacy', 'My results'], ['Doktorlar', 'Check-up', 'Online görüşme', 'Eczane', 'Sonuçlarım']), emoji: '🩺',
      hero: T2(['Care that fits your day', 'Book a doctor or a check-up in minutes.', 'Book now'], ['Gününe uyan sağlık hizmeti', 'Dakikalar içinde doktor ya da check-up randevusu al.', 'Randevu al']), row: T2('Popular services', 'Popüler hizmetler'),
      items: [[['#0b6e99', '#24a8d8', '🩺', 'Check-up', 'Full body'], T2('Annual Check-up', 'Yıllık Check-up')], [['#0f7b6c', '#2fbfa6', '💬', 'Online visit', 'Today, 15 min'], T2('Online Consultation', 'Online Görüşme')], [['#a3263d', '#e05570', '❤️', 'Cardiology', 'Specialist'], T2('Cardiology', 'Kardiyoloji')],
        [['#5b3cc4', '#8f72f0', '🦷', 'Dental', 'Cleaning & care'], T2('Dental Care', 'Diş Bakımı')], [['#9a6a12', '#e0a93b', '👁️', 'Eye exam', 'Same week'], T2('Eye Exam', 'Göz Muayenesi')], [['#36454f', '#6b7d8a', '🧪', 'Lab tests', 'Results online'], T2('Lab Tests', 'Laboratuvar')]],
      vocab: T2({ add: 'Book', added: '✓ Booked', toast: 'Appointment booked', landCta: 'Book appointment', landDone: '✓ Appointment booked', cta: 'Book now', cardCta: 'Book', landText: 'Next available slot: tomorrow 10:30.' },
        { add: 'Randevu al', added: '✓ Alındı', toast: 'Randevun oluşturuldu', landCta: 'Randevu al', landDone: '✓ Randevu oluşturuldu', cta: 'Randevu al', cardCta: 'Randevu al', landText: 'En yakın uygun saat: yarın 10:30.' }) },
    nonprofit: { nav: T2(['Our causes', 'Donate', 'Volunteer', 'Stories', 'About'], ['Projelerimiz', 'Bağış yap', 'Gönüllü ol', 'Hikayeler', 'Hakkımızda']), emoji: '🤝',
      hero: T2(['Every gift changes a story', 'Your donation goes straight to the field.', 'Donate now'], ['Her bağış bir hikayeyi değiştirir', 'Bağışın doğrudan sahaya ulaşır.', 'Bağış yap']), row: T2('Causes you can support', 'Destekleyebileceğin projeler'),
      items: [[['#0f6b4b', '#2fbf7a', '🌳', 'Plant trees', '72% funded'], T2('Reforest 10k', 'Ağaçlandırma')], [['#0b6e99', '#24a8d8', '💧', 'Clean water', '58% funded'], T2('Clean Water', 'Temiz Su')], [['#a85a00', '#f0961f', '📚', 'School kits', '81% funded'], T2('Books for All', 'Herkese Kitap')],
        [['#a3263d', '#e05570', '🍲', 'Hot meals', '64% funded'], T2('Warm Meals', 'Sıcak Yemek')], [['#5b3cc4', '#8f72f0', '🐾', 'Animal care', '45% funded'], T2('Shelter Care', 'Barınak Desteği')], [['#36454f', '#6b7d8a', '🏠', 'Emergency', 'Urgent'], T2('Emergency Fund', 'Acil Yardım')]],
      vocab: T2({ add: 'Donate', added: '✓ Thank you', toast: 'Thank you for your gift', landCta: 'Donate now', landDone: '✓ Thank you!', cta: 'Donate now', cardCta: 'Donate', landText: '€10 feeds a family for a day.' },
        { add: 'Bağış yap', added: '✓ Teşekkürler', toast: 'Bağışın için teşekkürler', landCta: 'Hemen bağış yap', landDone: '✓ Teşekkürler!', cta: 'Bağış yap', cardCta: 'Bağış yap', landText: '100 TL bir ailenin bir günlük yemeği.' }) },
    corporate: { nav: T2(['Products', 'Solutions', 'Pricing', 'Resources', 'Contact sales'], ['Ürünler', 'Çözümler', 'Fiyatlar', 'Kaynaklar', 'Satışla görüş']), emoji: '🏢',
      hero: T2(['Run your business on one platform', 'Trusted by 2,000+ teams worldwide.', 'Book a demo'], ['İşini tek platformda yönet', 'Dünyada 2.000+ ekip kullanıyor.', 'Demo talep et']), row: T2('Solutions', 'Çözümler'),
      items: [[['#14396b', '#2f7be0', '📊', 'Analytics', 'Real-time reports'], T2('Analytics Suite', 'Analitik')], [['#5a1f6b', '#a24fd6', '🤖', 'Automation', 'Workflows'], T2('Automation', 'Otomasyon')], [['#0f6b4b', '#2fbf7a', '🔐', 'Security', 'SSO & audit'], T2('Security', 'Güvenlik')],
        [['#8a3a00', '#e0761f', '☁️', 'Cloud', '99.99% uptime'], T2('Cloud', 'Bulut')], [['#3a3a3a', '#6e6e6e', '🧩', 'Integrations', '300+ apps'], T2('Integrations', 'Entegrasyonlar')], [['#00585c', '#14a3a8', '🎧', 'Support', '24/7 experts'], T2('Premium Support', 'Premium Destek')]],
      vocab: T2({ add: 'Learn more', added: '✓ Requested', toast: 'Our team will reach out', landCta: 'Book a demo', landDone: '✓ Demo booked', cta: 'Book a demo', cardCta: 'Learn more', landText: 'A 20-minute walkthrough tailored to your team.' },
        { add: 'İncele', added: '✓ Talep alındı', toast: 'Ekibimiz seninle iletişime geçecek', landCta: 'Demo talep et', landDone: '✓ Demo planlandı', cta: 'Demo talep et', cardCta: 'İncele', landText: 'Ekibine özel 20 dakikalık tanıtım.' }) },
    comparison: { nav: T2(['Insurance', 'Loans', 'Credit cards', 'Energy', 'Broadband'], ['Sigorta', 'Krediler', 'Kredi kartları', 'Enerji', 'İnternet']), emoji: '⚖️',
      hero: T2(['Compare and save in minutes', '50+ providers side by side.', 'Start comparing'], ['Dakikalar içinde karşılaştır, tasarruf et', '50+ sağlayıcı yan yana.', 'Karşılaştırmaya başla']), row: T2('Best deals today', 'Bugünün en iyi teklifleri'),
      items: [[['#1f4e9c', '#3d7be0', '🚗', 'from €19/mo', 'Car insurance · ★4.8'], T2('Car Insurance', 'Kasko')], [['#0f7b4b', '#2fbf7a', '💸', '4.9% APR', 'Personal loan · ★4.7'], T2('Personal Loan', 'İhtiyaç Kredisi')], [['#5b2bd1', '#8d63ff', '💳', '0% fee', 'Credit card · ★4.6'], T2('Credit Card', 'Kredi Kartı')],
        [['#a85a00', '#f0961f', '⚡', '-18%', 'Energy tariff · ★4.5'], T2('Energy', 'Enerji')], [['#0b6e99', '#24a8d8', '🌐', '500 Mbps', 'Broadband · ★4.6'], T2('Broadband', 'İnternet')], [['#36454f', '#6b7d8a', '🏠', 'from €9/mo', 'Home insurance · ★4.7'], T2('Home Insurance', 'Konut Sigortası')]],
      vocab: T2({ add: 'Compare', added: '✓ Added', toast: 'Added to comparison', landCta: 'See my best deal', landDone: '✓ Deal saved', cta: 'Start comparing', cardCta: 'Compare', landText: 'Prices updated today for your profile.' },
        { add: 'Karşılaştır', added: '✓ Eklendi', toast: 'Karşılaştırmaya eklendi', landCta: 'En iyi teklifimi gör', landDone: '✓ Teklif kaydedildi', cta: 'Karşılaştırmaya başla', cardCta: 'Karşılaştır', landText: 'Fiyatlar bugün senin profiline göre güncellendi.' }) },
    news: { nav: T2(['World', 'Business', 'Tech', 'Sport', 'Culture'], ['Dünya', 'Ekonomi', 'Teknoloji', 'Spor', 'Kültür']), emoji: '📰',
      hero: T2(['The stories that matter today', 'Independent journalism, every morning.', 'Subscribe'], ['Bugün önemli olan haberler', 'Her sabah bağımsız gazetecilik.', 'Abone ol']), row: T2('Top stories', 'Öne çıkanlar'),
      items: [[['#14396b', '#2f7be0', '🌍', 'World', 'Summit ends in deal'], T2('Climate summit ends in a deal', 'İklim zirvesi anlaşmayla bitti')], [['#0f6b4b', '#2fbf7a', '📈', 'Business', 'Markets close higher'], T2('Markets close higher', 'Piyasalar yükselişle kapandı')], [['#5a1f6b', '#a24fd6', '🤖', 'Tech', 'AI at work'], T2('How AI is changing work', 'Yapay zeka işi nasıl değiştiriyor')],
        [['#8a3a00', '#e0761f', '⚽', 'Sport', 'Derby tonight'], T2('Derby preview', 'Derbi öncesi')], [['#3a3a3a', '#6e6e6e', '🎭', 'Culture', 'Festival guide'], T2('Festival guide', 'Festival rehberi')], [['#00585c', '#14a3a8', '🌦️', 'Weather', 'Weekend outlook'], T2('Weekend weather', 'Hafta sonu hava')]],
      vocab: T2({ add: 'Read', added: '✓ Saved', toast: 'Saved to your reading list', landCta: 'Read the story', landDone: '✓ Saved for later', cta: 'Subscribe', cardCta: 'Read', landText: '3 free articles left this month.' },
        { add: 'Oku', added: '✓ Kaydedildi', toast: 'Okuma listene eklendi', landCta: 'Haberi oku', landDone: '✓ Sonra okumak için kaydedildi', cta: 'Abone ol', cardCta: 'Oku', landText: 'Bu ay 3 ücretsiz haber hakkın kaldı.' }) },
    tickets: { nav: T2(['Concerts', 'Theatre', 'Sports', 'Festivals', 'Cinema'], ['Konser', 'Tiyatro', 'Spor', 'Festival', 'Sinema']), emoji: '🎫',
      hero: T2(['Live it in person', 'Tickets for 5,000+ events this season.', 'Find events'], ['Canlı yaşa', 'Bu sezon 5.000+ etkinliğe bilet.', 'Etkinlik bul']), row: T2('This weekend', 'Bu hafta sonu'),
      items: [[['#4b1d6b', '#8a3fd6', '🎤', 'Live Concert', 'Sat · 21:00'], T2('Live Concert', 'Canlı Konser')], [['#7a2e00', '#d4561c', '🎭', 'Theatre', 'Fri · 20:00'], T2('Theatre Night', 'Tiyatro Gecesi')], [['#0f5132', '#1f8a55', '🏟️', 'Derby', 'Sun · 19:00'], T2('Derby Match', 'Derbi Maçı')],
        [['#1d3b8b', '#3f6fe0', '🎪', 'Festival', '3-day pass'], T2('Summer Festival', 'Yaz Festivali')], [['#00585c', '#14a3a8', '🎬', 'Premiere', 'Thu · 20:30'], T2('Film Premiere', 'Film Galası')], [['#3a3a3a', '#6e6e6e', '😂', 'Stand-up', 'Sat · 22:00'], T2('Comedy Night', 'Stand-up Gecesi')]],
      vocab: T2({ add: 'Get tickets', added: '✓ Reserved', toast: 'Tickets reserved', landCta: 'Get tickets', landDone: '✓ Tickets reserved', cta: 'Find events', cardCta: 'Get tickets', landText: 'Only a few seats left in your favourite section.' },
        { add: 'Bilet al', added: '✓ Ayrıldı', toast: 'Biletlerin ayrıldı', landCta: 'Bilet al', landDone: '✓ Biletler ayrıldı', cta: 'Etkinlik bul', cardCta: 'Bilet al', landText: 'Sevdiğin bölümde son birkaç koltuk kaldı.' }) },
    food: { nav: T2(['Restaurants', 'Offers', 'Groceries', 'Pickup', 'Orders'], ['Restoranlar', 'Kampanyalar', 'Market', 'Gel-al', 'Siparişlerim']), emoji: '🍕',
      hero: T2(['Hungry? We’re on it', 'Your favourites delivered in 25 minutes.', 'Order now'], ['Acıktın mı? Hemen geliyor', 'Favorilerin 25 dakikada kapında.', 'Sipariş ver']), row: T2('Popular near you', 'Yakınındaki popülerler'),
      items: [[['#b0331f', '#f0662e', '🍕', 'Pizza', '25–35 min'], T2('Margherita Pizza', 'Margherita Pizza')], [['#7a4a12', '#d48a2e', '🍔', 'Burger', '20–30 min'], T2('Classic Burger', 'Klasik Burger')], [['#0f6b4b', '#2fbf7a', '🥗', 'Salad', '15–25 min'], T2('Green Bowl', 'Yeşil Kase')],
        [['#a3263d', '#e05570', '🍣', 'Sushi', '30–40 min'], T2('Sushi Set', 'Suşi Seti')], [['#8a5a00', '#e0b040', '🌯', 'Wrap', '15–20 min'], T2('Chicken Wrap', 'Tavuk Dürüm')], [['#5a3a2a', '#a06a4a', '☕', 'Coffee', '10–15 min'], T2('Coffee & Cake', 'Kahve & Tatlı')]],
      vocab: T2({ add: 'Add', added: '✓ Added', toast: 'Added to your order', landCta: 'Order again', landDone: '✓ Order placed', cta: 'Order now', cardCta: 'Add', landText: 'Your favourite is open and ready to deliver.' },
        { add: 'Ekle', added: '✓ Eklendi', toast: 'Siparişine eklendi', landCta: 'Tekrar sipariş ver', landDone: '✓ Sipariş verildi', cta: 'Sipariş ver', cardCta: 'Ekle', landText: 'Favori restoranın açık ve teslimata hazır.' }) },
    automotive: { nav: T2(['Models', 'Electric', 'Offers', 'Test drive', 'Service'], ['Modeller', 'Elektrikli', 'Kampanyalar', 'Test sürüşü', 'Servis']), emoji: '🚗',
      hero: T2(['Meet the new electric range', 'Up to 520 km on a single charge.', 'Book a test drive'], ['Yeni elektrikli seriyle tanış', 'Tek şarjla 520 km’ye kadar.', 'Test sürüşü planla']), row: T2('Models', 'Modeller'),
      items: [[['#14396b', '#2f7be0', '🚙', 'SUV', 'Hybrid · 7 seats'], T2('Family SUV', 'Aile SUV')], [['#0f6b4b', '#2fbf7a', '🔋', 'EV', '520 km range'], T2('City EV', 'Şehir EV')], [['#7a1d1d', '#d0473b', '🏎️', 'Sport', '0–100 in 4.2 s'], T2('Sport Coupé', 'Spor Coupé')],
        [['#3a3a3a', '#6e6e6e', '🚘', 'Sedan', 'Executive'], T2('Executive Sedan', 'Sedan')], [['#8a5a00', '#e0b040', '🛻', 'Pickup', '4x4'], T2('Adventure Pickup', 'Pickup')], [['#00585c', '#14a3a8', '🔧', 'Service', 'Book online'], T2('Service Plan', 'Bakım Paketi')]],
      vocab: T2({ add: 'Configure', added: '✓ Saved', toast: 'Saved to your garage', landCta: 'Book a test drive', landDone: '✓ Test drive booked', cta: 'Book a test drive', cardCta: 'Configure', landText: 'Pick a dealer and a time that suits you.' },
        { add: 'Yapılandır', added: '✓ Kaydedildi', toast: 'Garajına kaydedildi', landCta: 'Test sürüşü planla', landDone: '✓ Test sürüşü planlandı', cta: 'Test sürüşü planla', cardCta: 'Yapılandır', landText: 'Sana uygun bayi ve saati seç.' }) },
    realestate: { nav: T2(['Buy', 'Rent', 'New projects', 'Commercial', 'Saved'], ['Satılık', 'Kiralık', 'Yeni projeler', 'İşyeri', 'Favoriler']), emoji: '🏡',
      hero: T2(['Find a place to call home', '40,000+ listings, updated hourly.', 'Search homes'], ['Yuva diyebileceğin yeri bul', '40.000+ ilan, saatlik güncel.', 'İlan ara']), row: T2('New listings', 'Yeni ilanlar'),
      items: [[['#14396b', '#2f7be0', '🏙️', '2+1 · 95 m²', 'City centre'], T2('City Apartment', 'Şehir Merkezi Daire')], [['#0f6b4b', '#2fbf7a', '🏡', '4+1 · 210 m²', 'Garden villa'], T2('Garden Villa', 'Bahçeli Villa')], [['#8a3a00', '#e0761f', '🏘️', '3+1 · 140 m²', 'New project'], T2('Family Home', 'Aile Evi')],
        [['#3a3a3a', '#6e6e6e', '🏢', '1+1 · 60 m²', 'Studio'], T2('Studio Flat', 'Stüdyo Daire')], [['#00585c', '#14a3a8', '🌊', '3+1 · 160 m²', 'Sea view'], T2('Sea View Flat', 'Deniz Manzaralı')], [['#5a1f6b', '#a24fd6', '🏬', 'Shop · 80 m²', 'Commercial'], T2('Retail Unit', 'Dükkan')]],
      vocab: T2({ add: 'View', added: '✓ Saved', toast: 'Saved to your favourites', landCta: 'Book a viewing', landDone: '✓ Viewing booked', cta: 'Search homes', cardCta: 'View', landText: 'New listings match your saved search.' },
        { add: 'İncele', added: '✓ Kaydedildi', toast: 'Favorilerine eklendi', landCta: 'Görüntüleme randevusu al', landDone: '✓ Randevu alındı', cta: 'İlan ara', cardCta: 'İncele', landText: 'Kayıtlı aramana uyan yeni ilanlar var.' }) },
    rental: { nav: T2(['Stays', 'Villas', 'Apartments', 'Long stays', 'Trips'], ['Konaklama', 'Villalar', 'Daireler', 'Uzun süreli', 'Seyahatlerim']), emoji: '🛏️',
      hero: T2(['Stay somewhere special', 'Hand-picked homes, flexible cancellation.', 'Find a stay'], ['Özel bir yerde kal', 'Özenle seçilmiş evler, esnek iptal.', 'Konaklama bul']), row: T2('Stays you’ll love', 'Seveceğin konaklamalar'),
      items: [[['#0b6e99', '#24a8d8', '🏖️', 'Beach villa', '★4.9 · 6 guests'], T2('Beach Villa', 'Plaj Villası')], [['#0f6b4b', '#2fbf7a', '🌲', 'Forest cabin', '★4.8 · 4 guests'], T2('Forest Cabin', 'Orman Evi')], [['#8a3a00', '#e0761f', '🏙️', 'City loft', '★4.7 · 2 guests'], T2('City Loft', 'Şehir Loft')],
        [['#5a1f6b', '#a24fd6', '⛰️', 'Mountain chalet', '★4.9 · 8 guests'], T2('Mountain Chalet', 'Dağ Evi')], [['#3a3a3a', '#6e6e6e', '🏡', 'Garden house', '★4.6 · 5 guests'], T2('Garden House', 'Bahçeli Ev')], [['#00585c', '#14a3a8', '🌊', 'Sea apartment', '★4.8 · 3 guests'], T2('Sea Apartment', 'Deniz Kenarı Daire')]],
      vocab: T2({ add: 'Reserve', added: '✓ Reserved', toast: 'Added to your trip', landCta: 'Reserve now', landDone: '✓ Reserved', cta: 'Find a stay', cardCta: 'Reserve', landText: 'Your dates are still available. Free cancellation.' },
        { add: 'Rezerve et', added: '✓ Rezerve edildi', toast: 'Seyahatine eklendi', landCta: 'Hemen rezerve et', landDone: '✓ Rezerve edildi', cta: 'Konaklama bul', cardCta: 'Rezerve et', landText: 'Tarihlerin hâlâ müsait. Ücretsiz iptal.' }) },
  };
  const INDUSTRIES = {
    travel: {
      nav: { en: ['Flights', 'Hotels', 'Holidays', 'Miles', 'Check-in'], tr: ['Uçuşlar', 'Oteller', 'Tatiller', 'Mil Programı', 'Check-in'] },
      hero: { en: ['Where to next?', 'Fares to 120+ destinations, flexible dates.', 'Search flights'], tr: ['Sıradaki rota neresi?', '120+ destinasyona esnek tarihli uçuşlar.', 'Uçuş ara'], img: PX(1456297, 1600) },
      row: { en: 'Popular destinations', tr: 'Popüler destinasyonlar' },
      items: [[PX(4059793), 'Paris'], [PX(12762773), 'Istanbul'], [PX(356966), 'Rome'], [PX(3319712), { en: 'Maldives', tr: 'Maldivler' }], [PX(3379736), { en: 'Island resorts', tr: 'Ada tatilleri' }], [PX(13246889), { en: 'Bosphorus tours', tr: 'Boğaz turları' }]],
    },
    banking: {
      nav: { en: ['Cards', 'Loans', 'Savings', 'Investments', 'Insurance'], tr: ['Kartlar', 'Krediler', 'Birikim', 'Yatırım', 'Sigorta'] },
      hero: { en: ['A card for every plan', 'Cashback, miles and zero annual fee options.', 'Compare cards'], tr: ['Her plana uygun bir kart', 'Nakit iade, mil ve aidatsız kart seçenekleri.', 'Kartları karşılaştır'] },
      row: { en: 'Cards for you', tr: 'Sana uygun kartlar' },
      items: [[cardSvg('#1d2b53', '#3c5aa6', 'BRAND', 'CLASSIC'), { en: 'Classic Card', tr: 'Classic Kart' }], [cardSvg('#8a6a1f', '#d8b25a', 'BRAND', 'GOLD'), { en: 'Gold Card', tr: 'Gold Kart' }],
        [cardSvg('#0d6e6e', '#2fb3a8', 'BRAND', 'TRAVEL'), { en: 'Travel Card', tr: 'Travel Kart' }], [cardSvg('#2b2b2b', '#6b6b6b', 'BRAND', 'PLATINUM'), { en: 'Platinum Card', tr: 'Platinum Kart' }],
        [cardSvg('#6a2c91', '#b05cd6', 'BRAND', 'STUDENT'), { en: 'Student Card', tr: 'Genç Kart' }], [cardSvg('#7a1d1d', '#d0473b', 'BRAND', 'BUSINESS'), { en: 'Business Card', tr: 'Ticari Kart' }]],
    },
    grocery: {
      nav: { en: ['Fresh Produce', 'Bakery', 'Dairy', 'Snacks', 'Drinks'], tr: ['Meyve & Sebze', 'Fırın', 'Süt Ürünleri', 'Atıştırmalık', 'İçecek'] },
      hero: { en: ['Fresh groceries in 30 minutes', 'Farm-fresh produce delivered to your door.', 'Shop now'], tr: ['30 dakikada taze market', 'Tarladan kapına taze ürünler.', 'Alışverişe başla'], img: 'https://cdn.pixabay.com/photo/2018/02/12/09/00/the-market-3147758_1280.jpg' },
      row: { en: 'Fresh picks', tr: 'Taze seçimler' },
      items: [['https://cdn.pixabay.com/photo/2016/07/02/22/42/berries-1493905_640.jpg', { en: 'Blueberries', tr: 'Yaban Mersini' }], ['https://cdn.pixabay.com/photo/2023/10/01/19/14/oranges-8287967__340.jpg', { en: 'Oranges', tr: 'Portakal' }],
        ['https://cdn.pixabay.com/photo/2021/10/31/14/43/avocados-6757663__340.jpg', { en: 'Avocados', tr: 'Avokado' }], ['https://cdn.pixabay.com/photo/2018/08/08/16/17/potatoes-3592527__340.jpg', { en: 'Potatoes', tr: 'Patates' }],
        ['https://cdn.pixabay.com/photo/2014/08/20/23/10/raspberries-422979__340.jpg', { en: 'Raspberries', tr: 'Ahududu' }], ['https://cdn.pixabay.com/photo/2016/05/16/22/47/onions-1397037__340.jpg', { en: 'Onions', tr: 'Soğan' }]],
    },
  };
  const IND_VOCAB = {
    travel: { en: { landCta: 'Book now', landDone: '✓ Selected', add: 'Book now', added: '✓ Selected', toast: 'Added to your trip', cardCta: 'Book now', cta: 'Book now', landText: 'Fares are moving fast. Complete your booking.' },
      tr: { landCta: 'Hemen rezervasyon yap', landDone: '✓ Seçildi', add: 'Rezervasyon yap', added: '✓ Seçildi', toast: 'Seyahatine eklendi', cardCta: 'Rezervasyon yap', cta: 'Rezervasyon yap', landText: 'Fiyatlar hızla değişiyor, rezervasyonunu tamamla.' } },
    banking: { en: { landCta: 'Apply now', landDone: '✓ Application started', add: 'Apply', added: '✓ Applied', toast: 'Application started', cardCta: 'Apply', cta: 'Apply now', landText: 'Pre-approved for you. Apply in 2 minutes.' },
      tr: { landCta: 'Hemen başvur', landDone: '✓ Başvuru başladı', add: 'Başvur', added: '✓ Başvuruldu', toast: 'Başvurun başladı', cardCta: 'Başvur', cta: 'Hemen başvur', landText: 'Sana özel ön onaylı. 2 dakikada başvur.' } },
  };
  const TILE_TR = { 'Car': 'Kasko', 'Full cover': 'Tam kapsam', 'Home': 'Konut', 'Fire & theft': 'Yangın & hırsızlık', 'Health': 'Sağlık', 'Family plan': 'Aile planı', 'Travel': 'Seyahat',
    'Worldwide': 'Tüm dünyada', 'Pet': 'Evcil hayvan', 'Vet cover': 'Veteriner güvencesi', 'Device': 'Cihaz', 'Screen & theft': 'Ekran & hırsızlık',
    '5G · Unlimited calls': '5G · Sınırsız konuşma', 'Unlimited': 'Sınırsız', '5G · Family sharing': '5G · Aile paylaşımı', 'Fibre home internet': 'Fiber ev interneti',
    'Roaming pack': 'Yurt dışı paketi', 'TV channels': 'TV kanalı', 'Happy birthday': 'İyi ki doğdun', 'Thank you': 'Teşekkürler', 'Season’s greetings': 'Mutlu yıllar',
    'For your team': 'Ekibin için', 'Just because': 'Sebepsiz sürpriz', 'Congrats, grad!': 'Tebrikler mezun!', 'Live 67′': 'Canlı 67′', 'Boost 3.50': 'Artırım 3.50',
    'was 2.80': 'önceki 2.80', 'Cup final': 'Kupa finali', 'Outright winner': 'Şampiyon tahmini', 'Lotto': 'Loto', 'Draw: Saturday': 'Çekiliş: Cumartesi', 'Scratch': 'Kazı kazan',
    'Instant win': 'Anında kazan', 'Jackpot': 'İkramiye', 'Rolls over again': 'Yine devretti', 'Syndicate': 'Ortak bilet', 'Play together': 'Birlikte oyna', 'Lucky 5': 'Şanslı 5',
    'Daily draw': 'Günlük çekiliş', 'Results': 'Sonuçlar', 'Last draw': 'Son çekiliş', 'Space racing': 'Uzay yarışı', 'Fantasy RPG': 'Fantastik RPG', 'Strategy': 'Strateji',
    'Survival': 'Hayatta kalma', 'Racing': 'Yarış', 'Puzzle': 'Bulmaca', 'Data Science': 'Veri Bilimi', '12 weeks · Beginner': '12 hafta · Başlangıç', 'UX Design': 'UX Tasarım',
    '8 weeks · All levels': '8 hafta · Her seviye', '6 weeks · Beginner': '6 hafta · Başlangıç', 'Marketing': 'Pazarlama', '4 weeks · Pro': '4 hafta · İleri', 'English': 'İngilizce',
    'B2 · Speaking': 'B2 · Konuşma', 'AI Basics': 'Yapay Zeka', '3 weeks · Intro': '3 hafta · Giriş', 'Frontend Dev': 'Frontend', 'Remote · Full-time': 'Uzaktan · Tam zamanlı',
    'Product Designer': 'Ürün Tasarımcısı', 'Hybrid · Full-time': 'Hibrit · Tam zamanlı', 'Growth Lead': 'Büyüme Lideri', 'On-site · Senior': 'Ofiste · Kıdemli',
    'Field Engineer': 'Saha Mühendisi', 'Full-time': 'Tam zamanlı', 'Data Analyst': 'Veri Analisti', 'Remote · Mid': 'Uzaktan · Orta seviye', 'Account Manager': 'Müşteri Yöneticisi',
    'Hybrid': 'Hibrit', 'Check-up': 'Check-up', 'Full body': 'Tüm vücut', 'Online visit': 'Online görüşme', 'Today, 15 min': 'Bugün, 15 dk', 'Cardiology': 'Kardiyoloji',
    'Specialist': 'Uzman', 'Dental': 'Diş', 'Cleaning & care': 'Temizlik & bakım', 'Eye exam': 'Göz muayenesi', 'Same week': 'Aynı hafta', 'Lab tests': 'Tahliller',
    'Results online': 'Sonuçlar online', 'Plant trees': 'Ağaç dik', '72% funded': '%72 tamamlandı', 'Clean water': 'Temiz su', '58% funded': '%58 tamamlandı',
    'School kits': 'Okul setleri', '81% funded': '%81 tamamlandı', 'Hot meals': 'Sıcak yemek', '64% funded': '%64 tamamlandı', 'Animal care': 'Hayvan bakımı',
    '45% funded': '%45 tamamlandı', 'Emergency': 'Acil yardım', 'Urgent': 'Acil', 'Analytics': 'Analitik', 'Real-time reports': 'Anlık raporlar', 'Automation': 'Otomasyon',
    'Workflows': 'İş akışları', 'Security': 'Güvenlik', 'SSO & audit': 'SSO & denetim', 'Cloud': 'Bulut', '99.99% uptime': '%99,99 erişilebilirlik', 'Integrations': 'Entegrasyon',
    '300+ apps': '300+ uygulama', 'Support': 'Destek', '24/7 experts': '7/24 uzman', 'from €19/mo': 'aylık €19’dan', 'Car insurance · ★4.8': 'Kasko · ★4.8',
    'Personal loan · ★4.7': 'İhtiyaç kredisi · ★4.7', '0% fee': '%0 ücret', 'Credit card · ★4.6': 'Kredi kartı · ★4.6', 'Energy tariff · ★4.5': 'Enerji tarifesi · ★4.5',
    'Broadband · ★4.6': 'İnternet · ★4.6', 'from €9/mo': 'aylık €9’dan', 'Home insurance · ★4.7': 'Konut sigortası · ★4.7', 'World': 'Dünya', 'Summit ends in deal': 'Zirve anlaşmayla bitti',
    'Business': 'Ekonomi', 'Markets close higher': 'Piyasalar yükselişte', 'Tech': 'Teknoloji', 'AI at work': 'İşte yapay zeka', 'Sport': 'Spor', 'Derby tonight': 'Bu akşam derbi',
    'Culture': 'Kültür', 'Festival guide': 'Festival rehberi', 'Weather': 'Hava durumu', 'Weekend outlook': 'Hafta sonu', 'Live Concert': 'Canlı Konser', 'Sat · 21:00': 'Cmt · 21:00',
    'Theatre': 'Tiyatro', 'Fri · 20:00': 'Cum · 20:00', 'Derby': 'Derbi', 'Sun · 19:00': 'Paz · 19:00', 'Festival': 'Festival', '3-day pass': '3 günlük kombine', 'Premiere': 'Gala',
    'Thu · 20:30': 'Per · 20:30', 'Stand-up': 'Stand-up', 'Sat · 22:00': 'Cmt · 22:00', 'Pizza': 'Pizza', '25–35 min': '25–35 dk', 'Burger': 'Burger', '20–30 min': '20–30 dk',
    'Salad': 'Salata', '15–25 min': '15–25 dk', 'Sushi': 'Suşi', '30–40 min': '30–40 dk', 'Wrap': 'Dürüm', '15–20 min': '15–20 dk', 'Coffee': 'Kahve', '10–15 min': '10–15 dk',
    'SUV': 'SUV', 'Hybrid · 7 seats': 'Hibrit · 7 koltuk', 'EV': 'Elektrikli', '520 km range': '520 km menzil', '0–100 in 4.2 s': '0–100: 4,2 sn', 'Sedan': 'Sedan',
    'Executive': 'Makam', 'Pickup': 'Pickup', 'Service': 'Bakım', 'Book online': 'Online randevu', 'City centre': 'Şehir merkezi', 'Garden villa': 'Bahçeli villa',
    'New project': 'Yeni proje', 'Studio': 'Stüdyo', 'Sea view': 'Deniz manzaralı', 'Shop · 80 m²': 'Dükkan · 80 m²', 'Commercial': 'Ticari', 'Beach villa': 'Plaj villası',
    '★4.9 · 6 guests': '★4.9 · 6 kişi', 'Forest cabin': 'Orman evi', '★4.8 · 4 guests': '★4.8 · 4 kişi', 'City loft': 'Şehir loft', '★4.7 · 2 guests': '★4.7 · 2 kişi',
    'Mountain chalet': 'Dağ evi', '★4.9 · 8 guests': '★4.9 · 8 kişi', 'Garden house': 'Bahçeli ev', '★4.6 · 5 guests': '★4.6 · 5 kişi', 'Sea apartment': 'Deniz kenarı daire',
    '★4.8 · 3 guests': '★4.8 · 3 kişi', 'Lions v Eagles': 'Lions - Eagles', 'Comets v Bulls': 'Comets - Bulls', 'Rossi v Kane': 'Rossi - Kane' };
  Object.keys(DRAWN).forEach((k) => {
    const D = DRAWN[k];
    const trT = (t) => { const u = t.slice(); u[3] = TILE_TR[u[3]] || u[3]; u[4] = TILE_TR[u[4]] || u[4]; return u; };
    INDUSTRIES[k] = { nav: D.nav, hero: { en: D.hero.en, tr: D.hero.tr, emoji: D.emoji }, row: D.row, items: D.items.map(([t, n]) => [{ en: tile(...t), tr: tile(...trT(t)) }, n]) };
    IND_VOCAB[k] = D.vocab;
  });
  const IND_ALIAS = { airline: 'travel', airlines: 'travel', hospitality: 'travel', tourism: 'travel', hotel: 'travel', hotels: 'travel', ota: 'travel',
    bank: 'banking', finance: 'banking', financial: 'banking', fintech: 'banking', financialservices: 'banking', bfsi: 'banking',
    supermarket: 'grocery', fmcg: 'grocery', retailgrocery: 'grocery', qcommerce: 'grocery',
    // Use Case Library industry names
    airlines: 'travel', onlinetravelagency: 'travel', onlinerentalbooking: 'rental', onlinerentalandbooking: 'rental', rentalbooking: 'rental',
    bankingfinance: 'banking', bankingandfinance: 'banking', digitalbanking: 'banking', financialservices2: 'banking',
    corporatebusiness: 'corporate', business: 'corporate', b2b: 'corporate', saas: 'corporate',
    ebettinglottery: 'lottery', ebettingandlottery: 'lottery', ebetting: 'lottery', sportsbetting: 'betting', sportsbook: 'betting',
    entertainmentticketing: 'tickets', entertainmentandticketing: 'tickets', ticketing: 'tickets', events: 'tickets', entertainment: 'tickets',
    games: 'gaming', healthcare: 'health', pharmacy: 'health', jobsemployment: 'jobs', jobsandemployment: 'jobs', recruitment: 'jobs', employment: 'jobs',
    mediaandpublishing: 'news', mediapublishing: 'news', newspublishing: 'news', media: 'news', publishing: 'news',
    nonprofitorganization: 'nonprofit', nonprofit: 'nonprofit', charity: 'nonprofit', ngo: 'nonprofit',
    onlineeducation: 'education', edtech: 'education', elearning: 'education',
    realestateclassifieds: 'realestate', realestate: 'realestate', classifieds: 'realestate', property: 'realestate',
    restaurantsanddelivery: 'food', restaurantsdelivery: 'food', restaurants: 'food', fooddelivery: 'food', delivery: 'food', qsr: 'food',
    telecommunications: 'telco', telecom: 'telco', telco: 'telco', mobileoperator: 'telco',
    supermarketsstores: 'grocery', supermarkets: 'grocery', grocery: 'grocery',
    giftcards: 'giftcards', giftcard: 'giftcards', cars: 'automotive', auto: 'automotive', automotive: 'automotive' };
  const IND_KEYWORDS = [[/hotel|resort|\bstays?\b|rental|booking|villa|airbnb|hostel/, 'rental'], [/airline|flight|travel|\btour|\bota\b/, 'travel'],
    [/fintech|payment|wallet|\bbank|financ|credit|\bloans?\b|invest/, 'banking'], [/insur/, 'insurance'], [/telco|telecom|mobile operator|broadband|\bisp\b/, 'telco'],
    [/\bbet(s|ting)?\b|casino|sportsbook/, 'betting'], [/lotter|\blotto\b/, 'lottery'], [/\bgam(e|es|ing)\b/, 'gaming'],
    [/educat|e-?learning|\bcourses?\b|school|universit/, 'education'], [/\bjobs?\b|career|recruit|employ/, 'jobs'], [/health|pharma|clinic|hospital|wellness/, 'health'],
    [/charit|non.?profit|\bngo\b|donat/, 'nonprofit'], [/\bb2b\b|saas|software|corporate/, 'corporate'], [/comparison|compare/, 'comparison'],
    [/\bnews\b|media|publish|magazine/, 'news'], [/ticket|entertain|cinema|concert|theatre|theater/, 'tickets'], [/restaurant|food|delivery|\bqsr\b|\bcafe/, 'food'],
    [/automotive|\bcars?\b|vehicle|motors?\b|dealership/, 'automotive'], [/real ?estate|propert|classified/, 'realestate'], [/gift ?cards?/, 'giftcards'],
    [/grocer|supermarket|\bfmcg\b/, 'grocery']];
  function demoIndustry(x) {
    if (!x) return null; const raw = String(x).toLowerCase(), k = raw.replace(/[^a-z]/g, '');
    const hit = INDUSTRIES[k] || INDUSTRIES[IND_ALIAS[k]]; if (hit) return hit;
    const m = IND_KEYWORDS.find(([re]) => re.test(raw)); return m ? INDUSTRIES[m[1]] || null : null;
  }
  function demoStore(I, cfg, name, domain, tr) {
    const L = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v[tr ? 'tr' : 'en'] : v);
    const items = I.items.map(([src0, n]) => { const src = L(src0); return [src.startsWith('data:') ? src.replace(/BRAND/g, encodeURIComponent(String(name).toUpperCase().slice(0, 12))) : src, L(n)]; });
    const shelf = items.slice();
    if (!(cfg.images && String(cfg.images).length)) {
      // The product the use case names (e.g. productTitle=Tofu) leads: a matching demo item moves first, otherwise a drawn
      // tile with its name is shown instead of an unrelated demo photo.
      const want = String(cfg.productTitle || cfg.landTitle || '').trim();
      if (want) {
        const w = want.toLowerCase(), j = items.findIndex((x) => { const n = String(x[1] || '').toLowerCase(); return n && (w.includes(n) || n.includes(w)); });
        if (j > 0) items.unshift(items.splice(j, 1)[0]);
        else if (j < 0 && want.length <= 40) {
          const c = '#' + String(cfg.color || '10296E').replace(/[^0-9a-f]/gi, '').slice(0, 6);
          const lines = xs(want).split(/\s+/).reduce((a, wd) => { const l = a[a.length - 1]; if (l && (l + ' ' + wd).length <= 14) a[a.length - 1] = l + ' ' + wd; else a.push(wd); return a; }, []).slice(0, 3);
          const tx = lines.map((l, i) => `<text x="300" y="${300 - (lines.length - 1) * 34 + i * 68}" text-anchor="middle" font-family="Arial" font-weight="700" font-size="56" fill="${c}">${l}</text>`).join('');
          items.unshift(['data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><rect width="600" height="600" fill="#f4f5f8"/><circle cx="300" cy="300" r="210" fill="${c}" opacity=".08"/><circle cx="300" cy="300" r="150" fill="#fff"/>${tx}</svg>`), want]);
        }
      }
      window.UC_IMAGES = items.map((x) => x[0]); window.UC_PNAMES = items.map((x) => x[1]);
    }
    const key = Object.keys(INDUSTRIES).find((k) => INDUSTRIES[k] === I), V = IND_VOCAB[key] && IND_VOCAB[key][tr ? 'tr' : 'en'];
    if (V) Object.keys(V).forEach((k) => { if (cfg[k] == null || cfg[k] === '') cfg[k] = V[k]; });
    const hero = L(I.hero), lg = domain ? `<img data-uc-logo="${esc(domain)}" alt="" class="lgi">` : '';
    return `<div class="uc-demo"><div class="nb">${lg}<span class="lg">${esc(name)}</span><nav>${L(I.nav).map((x) => `<span>${esc(x)}</span>`).join('')}</nav><span class="ic"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 5-6 8-6s6.5 2 8 6"/></svg><svg viewBox="0 0 24 24"><path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/></svg></span></div>
      <div class="hero"${I.hero.img ? '' : ' data-plain'}>${I.hero.img ? `<img src="${esc(I.hero.img)}" alt="">` : ''}${I.hero.emoji ? `<span class="deco">${I.hero.emoji}</span>` : ''}<div class="tx"><h1>${esc(hero[0])}</h1><p>${esc(hero[1])}</p><b>${esc(hero[2])}</b></div></div>
      <div class="row"><h3>${esc(L(I.row))}</h3><div class="grid">${shelf.slice(0, 4).map(([src, n]) => `<div class="it"><img src="${esc(src)}" alt=""><span>${esc(n)}</span></div>`).join('')}</div></div></div>`;
  }
  // ---------- Seasonal themes (theme=christmas | newyear | valentine | halloween) ----------
  // Static, deterministic decorations (so GIF / MP4 frames are identical every time) + a festive accent on cards.
  const THEMES = {
    christmas: { accent: '#c8102e', accent2: '#1f6b3a', glyphs: ['❄', '❅', '❆'], glyphColor: 'rgba(255,255,255,.9)', lights: ['#e63946', '#f4c430', '#2a9d8f', '#4cc9f0'], tag: '🎄', snow: true },
    newyear: { accent: '#b8860b', accent2: '#111', glyphs: ['✦', '✧', '★'], glyphColor: '#e9c46a', lights: ['#f4c430', '#ffd166', '#e9c46a', '#fff1b8'], tag: '🎆', confetti: ['#f4c430', '#e9c46a', '#ffffff', '#c0c0c0', '#d4a017'] },
    valentine: { accent: '#e0245e', accent2: '#8b0a35', glyphs: ['♥', '♡', '♥'], glyphColor: '#ff6b9a', lights: ['#ff4d6d', '#ff8fab', '#ffccd5', '#c9184a'], tag: '💘' },
    halloween: { accent: '#e8772e', accent2: '#2b123d', glyphs: ['✦', '🦇', '✦'], glyphColor: '#f4a261', lights: ['#e8772e', '#7b2cbf', '#f4a261', '#e8772e'], tag: '🎃' },
  };
  const THEME_ALIAS = { xmas: 'christmas', noel: 'christmas', holiday: 'christmas', holidays: 'christmas', winter: 'christmas', yilbasi: 'newyear', yılbaşı: 'newyear', nye: 'newyear',
    newyears: 'newyear', 'new-year': 'newyear', new_year: 'newyear', valentines: 'valentine', sevgililer: 'valentine', love: 'valentine', cadilar: 'halloween' };
  function applyTheme(name, scr) {
    if (!name) return; let k = String(name).toLowerCase().trim(); k = THEMES[k] ? k : THEME_ALIAS[k] || THEME_ALIAS[k.replace(/[^a-zı]/g, '')]; const th = THEMES[k]; if (!th) return;
    const root = document.documentElement; root.classList.add('uc-theme', 'uc-theme-' + k);
    root.style.setProperty('--theme', th.accent); root.style.setProperty('--theme2', th.accent2);
    let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const W = 100, bulbs = 26;
    const garland = `<svg class="g" viewBox="0 0 ${W * 10} 60" preserveAspectRatio="none"><path d="M0 8 Q ${W * 2.5} 52 ${W * 5} 10 T ${W * 10} 8" fill="none" stroke="${th.accent2}" stroke-width="3" opacity=".8"/>` +
      Array.from({ length: bulbs }, (_, i) => { const x = (i + 0.5) * (W * 10 / bulbs), u = x / (W * 10), y = 8 + 40 * Math.sin(Math.PI * ((u * 2) % 1)) * (u < 0.5 ? 1 : 1) + 6;
        return `<circle cx="${x}" cy="${y}" r="7" fill="${th.lights[i % th.lights.length]}"/><circle cx="${x}" cy="${y}" r="13" fill="${th.lights[i % th.lights.length]}" opacity=".25"/>`; }).join('') + '</svg>';
    const bits = Array.from({ length: 34 }, () => {
      const x = (rnd() * 100).toFixed(1), y = (rnd() * 100).toFixed(1), sz = (10 + rnd() * 16).toFixed(0), op = (0.35 + rnd() * 0.5).toFixed(2), r = (rnd() * 360).toFixed(0);
      if (th.confetti && rnd() < 0.6) return `<i class="cf" style="left:${x}%;top:${y}%;width:${(sz / 2.2).toFixed(0)}px;height:${(sz / 5).toFixed(0)}px;background:${th.confetti[Math.floor(rnd() * th.confetti.length)]};opacity:${op};rotate:${r}deg"></i>`;
      return `<i style="left:${x}%;top:${y}%;font-size:${sz}px;opacity:${op};color:${th.glyphColor};rotate:${r}deg">${th.glyphs[Math.floor(rnd() * th.glyphs.length)]}</i>`;
    }).join('');
    // Falling layer: snow (Christmas), gold confetti (New Year), hearts (Valentine). Positions are a pure function of the
    // timeline time, so live play, GIF / MP4 export and the thumbnail all show the same frame.
    const mob = (document.documentElement.dataset.surface === 'mobile'), FW = mob ? 390 : 1280, FH = mob ? 844 : 720;
    const kind = th.snow ? 'snow' : th.confetti ? 'conf' : k === 'valentine' ? 'heart' : null;
    let fall = '';
    if (kind) {
      const N = kind === 'snow' ? (mob ? 55 : 110) : (mob ? 30 : 60);
      const P = Array.from({ length: N }, () => ({ x: rnd() * FW, y: rnd() * FH, v: (kind === 'snow' ? 28 : 45) + rnd() * 60, a: 8 + rnd() * 22, w: 0.6 + rnd() * 1.4, ph: rnd() * 6.28,
        s: kind === 'snow' ? 3 + rnd() * 7 : 6 + rnd() * 8, r: rnd() * 360, rv: (rnd() - 0.5) * 240, c: th.confetti ? th.confetti[Math.floor(rnd() * th.confetti.length)] : '' }));
      fall = `<div class="fall ${kind}">` + P.map((q) => kind === 'snow' ? `<i style="width:${q.s.toFixed(1)}px;height:${q.s.toFixed(1)}px;opacity:${(0.55 + q.s / 22).toFixed(2)}"></i>`
        : kind === 'conf' ? `<i style="width:${(q.s * 0.9).toFixed(0)}px;height:${(q.s * 0.4).toFixed(0)}px;background:${q.c}"></i>` : `<i style="font-size:${(q.s * 1.4).toFixed(0)}px">♥</i>`).join('') + '</div>';
      (window.UC_FRAME_HOOKS = window.UC_FRAME_HOOKS || []).push((t) => {
        const els = document.querySelectorAll('.uc-deco .fall i');
        els.forEach((el, i) => { const q = P[i]; if (!q) return; const y = ((q.y + q.v * t) % (FH + 30)) - 15, x = q.x + Math.sin(q.ph + t * q.w) * q.a;
          el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)` + (kind === 'snow' ? '' : ` rotate(${(q.r + q.rv * t).toFixed(0)}deg)`); });
      });
    }
    const cap = th.snow ? `<svg class="cap" viewBox="0 0 1000 30" preserveAspectRatio="none"><path d="M0 0 H1000 V10 ${Array.from({ length: 25 }, (_, i) => { const x = 1000 - i * 40; return `Q ${x - 20} ${14 + (i % 3) * 7} ${x - 40} ${9 + (i % 2) * 3}`; }).join(' ')} V0 Z" fill="#fff"/></svg>` : '';
    scr.append(h(`<div class="uc-deco" aria-hidden="true"><div class="frost"></div><div class="bits">${bits}</div>${fall}${cap}${garland}</div>`));
    requestAnimationFrame(() => (window.UC_FRAME_HOOKS || []).forEach((f) => f(0)));
    root.dataset.themeTag = th.tag;
  }
  // texts without a coupon, used when coupon=NONE or discount=0
  function noOfferText(tr) {
    return tr ? { productText: 'Siparişini şimdi tamamla, favorilerin tükenmeden.', sheetTitle: 'Sana önerdiğimiz ürün', sheetText: 'Ürünü incele, beğenirsen sepetine ekle.', sheetCta: 'Sepete Ekle',
      kicker: 'SANA ÖZEL', title: 'Senin için seçtik', text: 'Tam aradığın şey olabilir. Bir göz at.', cta: 'Hemen Bak', done: '✓ Açılıyor', toast: 'Senin için seçtiklerimiz açıldı',
      emailText: 'Sepetindeki ürünler seni bekliyor. Kaldığın yerden devam et.', smsText: 'Favorilerin seni bekliyor, hemen göz at!' }
      : { productText: 'Complete your order before your picks sell out.', sheetTitle: 'Picked for you', sheetText: 'Take a look and add it to your basket.', sheetCta: 'Add to basket',
      kicker: 'PICKED FOR YOU', title: 'Made for your next visit', text: 'A shortcut to what you came back for.', cta: 'Take a look', done: '✓ Opening', toast: 'Your picks are open',
      emailText: 'Your picks are still waiting. Pick up where you left off.', smsText: 'Your favourites are waiting, take a look!' };
  }
  const logo = (domain, cls = '') => domain ? `<img data-uc-logo="${esc(domain)}" alt="" class="${cls}">` : `<span class="uc-logotext ${cls}">${esc(window.UC_BRANDNAME || '')}</span>`;
  // *text* → bold. Placeholders the use case left in the copy ({produto}, {link_carrinho}, [Topic A]…) are drawn as
  // dynamic-content tokens: links as a short underlined link on the brand's domain, everything else as a soft chip.
  const bold = (t) => esc(t).replace(/\*([^*]+)\*/g, '<b>$1</b>').replace(/\{([^{}]{1,40})\}/g, (m, k) => {
    if (/link|url|cart|carrinho|carrito|sepet|checkout|kasse|panier/i.test(k)) return `<u class="uc-phl">${esc((window.UC_DOMAIN || 'link') + '/…')}</u>`;
    return `<span class="uc-ph">${k.replace(/[_-]+/g, ' ')}</span>`;
  });

  // ---------------- WhatsApp (always mobile) ----------------
  function whatsapp(cfg) {
    const S = setup(cfg, 'mobile'), P = (k, ...a) => S.pick(k, 'wa', ...a);
    const q = cfg.question, a = cfg.answer;
    S.scr.append(h(`<div class="ucn-ios sc-ban" id="sc-ban" data-uc-hidden style="top:52px">
      <div class="ic light">${logo('whatsapp.com')}</div>
      <div class="main"><div class="l1">${esc(S.name)}<span>${esc(S.L.now)}</span></div><div class="b">${esc(P('notify', S.customer))}</div></div>
      <img class="thumb" data-uc-product="0" alt=""></div>`));
    S.scr.append(h(`<div class="ucw sc-wa" id="sc-wa" data-uc-hidden style="top:47px">
      <div class="ucw-head"><span class="ucw-back">‹</span><div class="ucw-av uc-wlogo">${logo(S.domain)}</div>
        <div><div class="ucw-name">${esc(S.name)} <span class="ucw-verified">✓</span></div><div class="ucw-sub">${esc(S.L.business)}</div></div><div class="ucw-actions">📹 📞</div></div>
      <div class="ucw-body"><div class="ucw-list">
        <div class="ucw-day">${esc(S.L.today)}</div>
        <div class="ucw-note">${esc(S.L.meta)}</div>
        <div class="ucw-msg in" id="sc-m1" data-uc-hidden>${bold(P('greeting', S.customer, S.name))}<span class="time">14:02</span></div>
        <div class="ucw-msg in sc-pmsg" id="sc-m2" data-uc-hidden><img class="media" data-uc-product="0" alt=""><span class="ttl" data-uc-pname="0">${esc(P('productTitle'))}</span><br>${bold(P('productText', S.discount, S.coupon))}<span class="time">14:02</span><div class="foot">${esc(S.name)}</div></div>
        <div class="ucw-btns" id="sc-btns" data-uc-hidden><button id="sc-cta">${esc(P('cta'))}</button><button>${esc(P('cta2'))}</button></div>
        ${q ? `<div class="ucw-msg out" id="sc-q" data-uc-hidden>${esc(q)}<span class="time">14:05 <span class="ticks">✓✓</span></span></div>
        <div class="ucw-typing" id="sc-dots" data-uc-hidden><i></i><i></i><i></i></div>
        <div class="ucw-msg in" id="sc-a" data-uc-hidden>${bold(a || '')}<span class="time">14:05</span></div>` : ''}
      </div></div>
      <div class="ucw-foot"><span style="font-size:26px">+</span><div class="ucw-input"><input id="sc-in" placeholder=""></div><span>📷</span><span>🎤</span></div></div>`));
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="ucp-sheet sc-sheet" id="sc-sheet" data-uc-hidden><div class="grab"></div>
      <div class="sc-srow"><img data-uc-product="0" alt=""><div><div class="sc-st">${esc(P('sheetTitle'))}</div><div class="sc-sx">${bold(P('sheetText', S.discount, S.coupon))}</div></div></div>
      ${S.noOffer ? '' : `<div class="sc-code">${esc(S.coupon)}</div>`}<button class="sc-btn" id="sc-go">${esc(P('sheetCta'))}</button></div>`));

    const T = UC.timeline({ duration: 30, cursor: 'tap' }), B = '#sc-wa .ucw-body';
    let t = 1.2;
    T.show('#sc-ban', t, { anim: 'down', dur: 0.45 });
    t += 1.8; T.tap('#sc-ban', t);
    t += 0.3; T.hide('#sc-ban', t, { dur: 0.2 }).show('#sc-wa', t, { anim: 'sheet', dur: 0.45 });
    t += 0.8; T.show('#sc-m1', t, { anim: 'up', dur: 0.3 });
    const chatFirst = q && cfg.order !== 'product';
    if (chatFirst) {   // agent asks → shopper answers with context → agent suggests → product card
      const list = S.scr.querySelector('#sc-wa .ucw-list');
      ['#sc-q', '#sc-dots', '#sc-a', '#sc-m2', '#sc-btns'].forEach((id) => list.append(list.querySelector(id)));
      t += 1.6; T.tap('#sc-in', t); T.type('#sc-in', q, t + 0.2, { cps: 24 });
      t += 0.4 + q.length / 24; T.tap('.ucw-foot span:last-child', t, { travel: 0.3 }).clear('#sc-in', t + 0.1);
      t += 0.15; T.show('#sc-q', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
      t += 0.4; T.show('#sc-dots', t, { anim: 'fade', dur: 0.2 }).chatScroll(B, t);
      t += 1.1; T.hide('#sc-dots', t, { dur: 0.01 }).show('#sc-a', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
      t += Math.min(2.6, 0.9 + String(a || '').length / 50);
      T.show('#sc-m2', t, { anim: 'up', dur: 0.35 }).chatScroll(B, t);
      t += 0.6; T.show('#sc-btns', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
      t += 2.2;
    } else {
    t += 1.3; T.show('#sc-m2', t, { anim: 'up', dur: 0.35 }).chatScroll(B, t);
    t += 0.6; T.show('#sc-btns', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
    }
    if (q && !chatFirst) {
      t += 2.2; T.tap('#sc-in', t); T.type('#sc-in', q, t + 0.2, { cps: 24 });
      t += 0.4 + q.length / 24; T.tap('.ucw-foot span:last-child', t, { travel: 0.3 }).clear('#sc-in', t + 0.1);
      t += 0.15; T.show('#sc-q', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
      t += 0.4; T.show('#sc-dots', t, { anim: 'fade', dur: 0.2 }).chatScroll(B, t);
      t += 1.1; T.hide('#sc-dots', t, { dur: 0.01 }).show('#sc-a', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
      t += Math.min(3.5, 1.2 + String(a || '').length / 45);
    } else if (!chatFirst) t += 2.4;
    T.tap('#sc-cta', t);
    t += 0.4; T.hide('#sc-wa', t, { anim: 'fade', dur: 0.3 });
    t += 0.5; T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-sheet', t, { anim: 'sheet', dur: 0.45 });
    t += 2.4; T.tap('#sc-go', t);
    if (S.noOffer) T.text('#sc-go', esc(cfg.added || (S.L === TXT.tr ? '✓ Sepete eklendi' : '✓ Added to basket')), t + 0.15).cls('#sc-go', 'ok', t + 0.15);
    T.duration = t + 1.8; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Exit-intent / coupon popup ----------------
  function popup(cfg) {
    const S = setup(cfg), P = (k, ...a) => S.pick(k, 'popup', ...a), showImg = cfg.product !== false;
    const inner = `${logo(S.domain, 'sc-plogo')}
      <div class="sc-kick">${esc(P('kicker'))}</div><h2>${esc(P('title', S.discount))}</h2><p>${bold(P('text'))}</p>
      <button class="cta" id="sc-cta">${esc(P('cta'))}</button>
      <div class="ucp-coupon" id="sc-coupon" data-uc-hidden><div class="code">${esc(S.coupon)}</div><button id="sc-copy">${esc(P('copy'))}</button></div>
      <div class="sc-no">${esc(P('close'))}</div>`;
    if (cfg.layout === 'card' || cfg.layout === 'inline') {   // small on-page card (no overlay, no coupon unless there is one)
      S.scr.append(h(`<div class="sc-icard${S.mobile ? ' m' : ''}" id="sc-pop" data-uc-hidden>${showImg ? '<img data-uc-product="0" alt="">' : ''}<div class="tx">
        <div class="sc-kick">${esc(P('kicker'))}</div><b>${bold(P('title', S.discount))}</b><p>${bold(P('text'))}</p>
        ${S.noOffer ? '' : `<div class="sc-code">${esc(S.coupon)}</div>`}<button class="cta" id="sc-cta">${esc(P('cta'))}</button></div><span class="x">×</span></div>`));
      const T = UC.timeline({ duration: 12, cursorStart: S.mobile ? null : [600, 300] });
      let t = 1.2; T.show('#sc-pop', t, { anim: S.mobile ? 'up' : 'left', dur: 0.5 });
      t += 2.8; T.tap('#sc-cta', t, { travel: 0.9 }).text('#sc-cta', esc(P('done')), t + 0.15).cls('#sc-cta', 'ok', t + 0.15);
      T.duration = t + 1.8; window.__UC_DURATION = T.duration; return T;
    }
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    if (S.mobile) {
      S.scr.append(h(`<div class="ucp-sheet sc-sheet sc-psheet" id="sc-pop" data-uc-hidden><div class="grab"></div>${showImg ? '<img class="sc-hero" data-uc-product="0" alt="">' : ''}${inner}</div>`));
    } else {
      S.scr.append(h(`<div class="uc-layer" id="sc-lay" data-uc-hidden><div class="ucp sc-pop${showImg ? ' two' : ''}" id="sc-pop">
        ${showImg ? '<img class="sc-side" data-uc-product="0" alt="">' : ''}<div class="ucp-pad">${inner}</div><div class="ucp-close">×</div></div></div>`));
    }
    S.scr.append(h(`<div class="ucb-toast sc-toast" id="sc-toast" data-uc-hidden><img data-uc-product="0" alt=""><div>${S.noOffer ? '' : `<b>${esc(S.coupon)}</b><br>`}${esc(P('toast', S.coupon))}</div></div>`));
    const T = UC.timeline({ duration: 20, cursorStart: S.mobile ? null : [760, 470] });
    let t = 1.0;
    if (!S.mobile && cfg.trigger !== 'time') { T.move([700, 6], t + 0.9, 0.9); t += 1.1; }   // exit intent: pointer leaves the page
    t += 0.3; T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 });
    if (S.mobile) T.show('#sc-pop', t, { anim: 'sheet', dur: 0.45 }); else T.show('#sc-lay', t, { anim: 'pop', dur: 0.45 });
    t += 2.6; T.tap('#sc-cta', t);
    if (S.noOffer) { T.text('#sc-cta', esc(P('done')), t + 0.15).cls('#sc-cta', 'ok', t + 0.15); t += 0.6; } else {
    t += 0.3; T.hide('#sc-cta', t, { dur: 0.15 }).show('#sc-coupon', t + 0.1, { anim: 'pop', dur: 0.35 });
    t += 1.6; T.tap('#sc-copy', t).text('#sc-copy', esc(P('done')), t + 0.15).cls('#sc-copy', 'ok', t + 0.15); }
    t += 1.3; T.hide(S.mobile ? '#sc-pop' : '#sc-lay', t, { anim: S.mobile ? 'fade' : 'pop', dur: 0.3 }).hide('#sc-dim', t, { dur: 0.3 });
    t += 0.5; T.show('#sc-toast', t, { anim: 'up', dur: 0.4 });
    T.duration = t + 2.4; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Spin to win ----------------
  function wheel(cfg) {
    const S = setup(cfg), P = (k, ...a) => S.pick(k, 'wheel', ...a);
    const segs = (Array.isArray(cfg.segments) && cfg.segments.length >= 4 ? cfg.segments : P('segments')).slice(0, 10);
    const n = segs.length, step = 360 / n, win = Math.max(0, Math.min(n - 1, cfg.win != null ? +cfg.win : (n > 2 ? 2 : 0)));
    const color = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#111';
    const alt = cfg.wheelAlt || '#ffffff';
    const grad = segs.map((_, i) => `${i % 2 ? alt : color} ${i * step}deg ${(i + 1) * step}deg`).join(',');
    const size = S.mobile ? 260 : 300;
    const segHtml = segs.map((lab, i) => `<div class="seg ${i % 2 ? 'd' : 'l'}" style="--a:${(i + 0.5) * step - 90}deg">${esc(lab)}</div>`).join('');
    const prize = cfg.prize || segs[win];
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="uc-layer" id="sc-lay" data-uc-hidden><div class="ucp sc-wheelpop${S.mobile ? ' m' : ''}" id="sc-pop">
      <div class="ucp-close">×</div>
      <div class="ucp-pad" id="sc-game"><div class="sc-kick">${esc(P('kicker'))}</div><h2>${esc(P('title'))}</h2><p>${esc(P('text'))}</p>
        <div class="ucp-wheel-wrap" style="--ws:${size}px"><div class="ucp-pointer"></div>
          <div class="ucp-wheel" id="sc-wheel" style="background:conic-gradient(${grad});--wheel-rim:${color}">${segHtml}<div class="hub">${logo(S.domain)}</div></div></div>
        <button class="cta" id="sc-spin">${esc(P('spin'))}</button></div>
      <div class="ucp-pad" id="sc-res" data-uc-hidden><div class="sc-kick">${esc(P('resultKicker'))}</div><h2>${esc(P('resultTitle'))}</h2>
        <div class="ucp-big">${esc(prize)}</div><p>${esc(P('resultText'))}</p>
        <div class="ucp-coupon"><div class="code">${esc(S.coupon)}</div><button id="sc-copy">${esc(P('copy'))}</button></div>
        <button class="cta" id="sc-go">${esc(P('cta'))}</button></div>
      <div class="ucp-confetti" id="sc-conf"></div></div></div>`));
    S.scr.append(h(`<div class="sc-sticky" id="sc-sticky" data-uc-hidden><span class="tag">${esc(S.coupon)}</span><span>${esc(prize)} ${esc(P('sticky'))}</span><span class="cd" id="sc-cd">23:59:59</span></div>`));
    const conf = S.scr.querySelector('#sc-conf'), cols = [color, '#f5b700', '#2e9e5b', '#e03a3a', '#7fb3e6'];
    for (let i = 0; i < 36; i++) { const c = document.createElement('i'); c.style.left = (3 + (i * 37) % 94) + '%'; c.style.background = cols[i % 5]; conf.appendChild(c); }
    const T = UC.timeline({ duration: 20, cursorStart: S.mobile ? null : [900, 560] });
    let t = 1.2;
    T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-lay', t, { anim: 'pop', dur: 0.5 });
    t += 1.8; T.tap('#sc-spin', t);
    t += 0.2; T.spin('#sc-wheel', 1800 - (win + 0.5) * step, t, 3.6).cls('#sc-spin', 'uc-pressed', t, { until: t + 3.6 });
    t += 4.0; T.hide('#sc-game', t, { dur: 0.2 }).show('#sc-res', t + 0.2, { anim: 'pop', dur: 0.45 }).show('#sc-conf', t + 0.2, { anim: 'none', dur: 0 });
    [...conf.children].forEach((c, i) => { const x0 = (i % 7 - 3) * 14, rot = (i * 47) % 360, d = (i % 6) * 0.05;
      T.tween(c, 'transform', 0, 1, t + 0.2 + d, 2.2, { ease: 'linear', fmt: (p) => `translate(${x0 * p}px, ${p * 560}px) rotate(${rot + p * 540}deg)` }); });
    t += 2.2; T.tap('#sc-copy', t).text('#sc-copy', esc(P('done')), t + 0.15).cls('#sc-copy', 'ok', t + 0.15);
    t += 1.4; T.tap('#sc-go', t);
    t += 0.3; T.hide('#sc-lay', t, { anim: 'pop', dur: 0.3 }).hide('#sc-dim', t, { dur: 0.3 });
    t += 0.4; T.show('#sc-sticky', t, { anim: 'up', dur: 0.45 }).countdown('#sc-cd', 86399, { at: t });
    T.duration = t + 2.2; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Web push / app push ----------------
  function push(cfg) {
    const S = setup(cfg), P = (k, ...a) => S.pick(k, 'push', ...a);
    const land = (id) => `<img class="sc-hero" data-uc-product="0" alt=""><div class="sc-st" data-uc-pname="0">${esc(P('landTitle'))}</div><div class="sc-sx">${bold(P('landText'))}</div><button class="sc-btn" id="${id}">${esc(P('landCta'))}</button>`;
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    if (S.mobile) {
      S.scr.append(h(`<div class="ucp-sheet sc-sheet sc-land" id="sc-land" data-uc-hidden><div class="grab"></div>${land('sc-buy')}</div>`));
      S.scr.append(h(`<div class="ucn-lock" id="sc-lock"><div class="clock">9:41</div><div class="date">${esc(cfg.date || '')}</div>
        <div class="ucn-ios" id="sc-n" data-uc-hidden><div class="ic light">${logo(S.domain)}</div><div class="main"><div class="l1">${esc(S.name)}<span>${esc(S.L.now)}</span></div>
        <div class="b"><b>${esc(P('title', S.customer))}</b> ${bold(P('text'))}</div></div><img class="thumb" data-uc-product="0" alt=""></div></div>`));
      const T = UC.timeline({ duration: 14, cursor: 'tap' });
      let t = 1.0; T.show('#sc-n', t, { anim: 'up', dur: 0.45 });
      t += 2.6; T.tap('#sc-n', t);
      t += 0.3; T.hide('#sc-lock', t, { anim: 'fade', dur: 0.35 });
      t += 0.8; T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-land', t, { anim: 'sheet', dur: 0.45 });
      t += 2.2; T.tap('#sc-buy', t).text('#sc-buy', esc(P('landDone')), t + 0.15).cls('#sc-buy', 'ok', t + 0.15);
      T.duration = t + 1.8; window.__UC_DURATION = T.duration; return T;
    }
    S.scr.append(h(`<div class="ucn-web" id="sc-n" data-uc-hidden><div class="top"><span class="chrome"></span>Google Chrome · ${esc(S.domain)}<span style="margin-left:auto">${esc(S.L.now)}</span></div>
      <div class="row"><div class="ic light">${logo(S.domain)}</div><div><div class="t">${esc(P('title', S.customer))}</div><div class="b">${bold(P('text'))}</div><div class="via">${esc(S.domain)}</div></div></div>
      <img class="hero" data-uc-product="0" alt=""><div class="acts"><button id="sc-cta">${esc(P('cta'))}</button><button>${esc(P('cta2'))}</button></div></div>`));
    S.scr.append(h(`<div class="uc-layer" id="sc-lay" data-uc-hidden><div class="ucp sc-pop two sc-qv"><img class="sc-side" data-uc-product="0" alt=""><div class="ucp-pad">${logo(S.domain, 'sc-plogo')}${land('sc-buy')}</div><div class="ucp-close">×</div></div></div>`));
    const T = UC.timeline({ duration: 14, cursorStart: [700, 520] });
    let t = 1.2; T.show('#sc-n', t, { anim: 'left', dur: 0.45 });
    t += 3.0; T.tap('#sc-cta', t, { travel: 0.9 });
    t += 0.4; T.hide('#sc-n', t, { anim: 'fade', dur: 0.3 });
    t += 0.5; T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-lay', t, { anim: 'pop', dur: 0.45 });
    t += 2.4; T.tap('#sc-buy', t, { travel: 0.8 }).text('#sc-buy', esc(P('landDone')), t + 0.15).cls('#sc-buy', 'ok', t + 0.15);
    T.duration = t + 1.8; window.__UC_DURATION = T.duration; return T;
  }

  // ---------------- Agent One ----------------
  function agent(cfg) {
    const S = setup(cfg), P = (k, ...a) => S.pick(k, 'agent', ...a);
    const cards = cfg.cards !== false, n = Math.max(2, Math.min(3, +cfg.count || 3));
    const quick = (Array.isArray(cfg.quick) ? cfg.quick : P('quick')).slice(0, 3), fin = (Array.isArray(cfg.final) ? cfg.final : P('final')).slice(0, 2);
    const av = `<div class="ucc-av uc-wlogo">${logo(S.domain)}</div>`;
    const prices = Array.isArray(cfg.prices) ? cfg.prices : [];
    const cardHtml = Array.from({ length: n }, (_, i) => `<div class="ucc-card"><div class="img"><img data-uc-product="${i}" alt=""></div><div class="t" data-uc-pname="${i}">${esc((cfg.labels && cfg.labels[i]) || '')}</div>${prices[i] ? `<div class="p">${esc(prices[i])}</div>` : ''}<button id="sc-add${i}">${esc(P('cardCta'))}</button></div>`).join('');
    S.scr.append(h(`<div class="ucc-launcher brand" id="sc-launch">${logo(S.domain)}</div>`));
    S.scr.append(h(`<div class="ucc-nudge" id="sc-nudge" data-uc-hidden>${esc(P('nudge'))}</div>`));
    if (!S.mobile) S.scr.append(h(`<div class="uc-dim light" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="ucc ${S.mobile ? 'mobile' : 'web wide'}" id="sc-chat" data-uc-hidden>
      <div class="ucc-head"><div class="logo uc-wlogo sc-hlogo">${logo(S.domain)}</div><div><div class="title">${esc(P('title'))}</div><div class="sub">${esc(P('sub'))}</div></div><div class="ctl"><span>–</span><span>×</span></div></div>
      <div class="ucc-body" id="sc-body"><div class="ucc-list">
        <div class="ucc-row bot" id="sc-m1" data-uc-hidden>${av}<div class="ucc-msg">${bold(P('greeting', S.name))}</div></div>
        <div class="ucc-qr" id="sc-q1" data-uc-hidden>${quick.map((x) => `<button>${esc(x)}</button>`).join('')}</div>
        <div class="ucc-row me" id="sc-u1" data-uc-hidden><div class="ucc-msg">${esc(P('question'))}</div></div>
        <div class="ucc-row bot" id="sc-d1" data-uc-hidden>${av}<div class="ucc-typing"><i></i><i></i><i></i></div></div>
        <div class="ucc-row bot" id="sc-m2" data-uc-hidden>${av}<div class="ucc-msg">${bold(P('answer'))}</div></div>
        ${cards ? `<div class="ucc-cards sc-cards" id="sc-cards" data-uc-hidden>${cardHtml}</div>
        <div class="ucc-row bot" id="sc-d2" data-uc-hidden>${av}<div class="ucc-typing"><i></i><i></i><i></i></div></div>
        <div class="ucc-row bot" id="sc-m3" data-uc-hidden>${av}<div class="ucc-msg">${bold(P('confirm'))}</div></div>` : ''}
        <div class="ucc-qr" id="sc-q2" data-uc-hidden>${fin.map((x, i) => `<button class="${i ? '' : 'sel'}">${esc(x)}</button>`).join('')}</div>
      </div></div>
      <div class="ucc-foot"><input id="sc-in" placeholder="${esc(P('placeholder'))}"><div class="send"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 20l18-8L3 4v6l12 2-12 2z"/></svg></div></div></div>`));
    const T = UC.timeline({ duration: 30, cursorStart: S.mobile ? null : [880, 500] }), B = '#sc-body', Q = P('question');
    let t = 0.8;
    T.show('#sc-nudge', t, { anim: 'left', dur: 0.4 });
    t += 1.6; T.tap('#sc-launch', t, { travel: 0.9 });
    t += 0.15; T.hide('#sc-nudge', t, { dur: 0.15 });
    if (!S.mobile) T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 });
    T.show('#sc-chat', t, { anim: S.mobile ? 'sheet' : 'up', dur: 0.45 });
    t += 0.6; T.show('#sc-m1', t, { anim: 'up', dur: 0.3 });
    t += 0.5; T.show('#sc-q1', t, { anim: 'fade', dur: 0.3 });
    t += 1.0; T.tap('#sc-in', t, { travel: 0.6 }); T.type('#sc-in', Q, t + 0.2, { cps: 24 });
    t += 0.4 + Q.length / 24; T.tap('#sc-chat .ucc-foot .send', t, { travel: 0.3 }).clear('#sc-in', t + 0.1);
    t += 0.15; T.hide('#sc-q1', t, { dur: 0.01 }).show('#sc-u1', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
    t += 0.3; T.show('#sc-d1', t, { anim: 'fade', dur: 0.2 }).chatScroll(B, t);
    t += 1.0; T.hide('#sc-d1', t, { dur: 0.01 }).show('#sc-m2', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
    if (cards) {
      t += 0.6; T.show('#sc-cards', t, { anim: 'left', dur: 0.5 }).chatScroll(B, t, 0.5);
      t += 2.0; T.tap('#sc-add0', t, { travel: 0.8 }).text('#sc-add0', esc(P('added')), t + 0.15).cls('#sc-add0', 'done', t + 0.15);
      t += 0.6; T.show('#sc-d2', t, { anim: 'fade', dur: 0.2 }).chatScroll(B, t);
      t += 0.9; T.hide('#sc-d2', t, { dur: 0.01 }).show('#sc-m3', t, { anim: 'up', dur: 0.3 }).chatScroll(B, t);
    }
    t += 0.5; T.show('#sc-q2', t, { anim: 'fade', dur: 0.3 }).chatScroll(B, t);
    t += 1.4; T.tap('#sc-q2 button', t, { travel: 0.7 });
    T.duration = t + 1.6; window.__UC_DURATION = T.duration;
    return T;
  }

  // Email shown as it really arrives: a phone mail app with the opened message (brand header, hero product,
  // headline, CTA, product picks, footer).
  function emailPhone(S, val, J0, id, extra = '') {
    return `<div class="sc-phone sm ${extra}" id="${id}" data-uc-hidden><div class="scr sc-mail">
      <div class="mbar"><span>‹ Inbox</span><span>⋯</span></div>
      <div class="msub">${esc(val('emailSubject', S.customer))}</div>
      <div class="mfrom"><div class="sc-av uc-wlogo">${logo(S.domain)}</div><div><b>${esc(S.name)}</b><small>to me · 09:41</small></div></div>
      <div class="mbody">
        <div class="mhead">${logo(S.domain, 'sc-plogo')}</div><div class="mfest"></div>
        ${val('emailImg') ? `<img class="mhero" src="${esc(val('emailImg'))}" alt="">` : '<img class="mhero" data-uc-product="0" alt="">'}
        <h3>${esc(val('emailTitle'))}</h3>
        <p>${bold(val('emailText', S.customer, S.coupon, S.discount))}</p>
        <div class="mbtn">${esc(val('emailCta'))}</div>
        <div class="mgrid">${[1, 2].map((k) => `<div><img data-uc-product="${k}" alt=""><span data-uc-pname="${k}"></span></div>`).join('')}</div>
        <div class="mfoot">${esc(S.domain)} · Unsubscribe</div>
      </div></div></div>`;
  }
  // ---------------- Journey: multi-step personalization story (web) ----------------
  // ad (social ad on a phone) → browse (category page + "learning" panel) → home (personalized recommendations)
  // → signup (account creation) → channels (email / SMS / push / WhatsApp side by side). Steps are optional.
  const JTXT = {
    tr: { labels: { ad: 'Sosyal medya reklamı', browse: 'Sitede geziniyor', home: 'Ana sayfa kişiselleşiyor', signup: 'Hesap oluşturuyor', channels: 'Tüm kanallarda tanınıyor' },
      adText: 'Yeni sezon burada. Keşfet 👇', adCta: 'Hemen Alışveriş Yap', sponsored: 'Sponsorlu', learning: 'Insider ilgi alanlarını öğreniyor',
      tags: ['Kategori ilgisi', 'Marka tercihi', 'Fiyat aralığı'], homeTitle: 'Senin için seçtiklerimiz', homeBadge: 'Kişiselleştirildi',
      complement: 'Tamamlayıcı ürünler', signupTitle: (d) => `Hesap oluştur, ${d} indirim kazan`, signupText: 'Favorilerini kaydet, sana özel fırsatları kaçırma.',
      email: 'E-posta adresin', signupCta: 'Hesap Oluştur', welcome: (c) => `Hoş geldin, ${c}! 🎉`,
      emailSubject: (c) => `${c}, senin için seçtiklerimiz`, emailTitle: 'Beğeneceğini düşündüklerimiz', emailCta: 'Hemen Keşfet', emailText: (c, k, d) => `Merhaba ${c}, sepetindeki ürünler seni bekliyor. *${k}* koduyla ${d} indirim senin.`,
      smsText: (b, c, k) => `${b}: ${c}, favorilerin seni bekliyor! ${k} koduyla indirim senin.`, pushTitle: (c) => `${c}, yeni gelenler tam senlik`,
      pushText: 'Sana özel önerileri keşfet.', whatsappText: (c) => `Merhaba ${c} 👋 İlgini çeken ürünlerde yeni seçenekler var.`, now: 'şimdi', today: 'Bugün' },
    en: { labels: { ad: 'Social ad', browse: 'Browses the site', home: 'Homepage gets personalized', signup: 'Creates an account', channels: 'Recognized on every channel' },
      adText: 'New season is here. Discover 👇', adCta: 'Shop Now', sponsored: 'Sponsored', learning: 'Insider is learning their interests',
      tags: ['Category interest', 'Brand affinity', 'Price range'], homeTitle: 'Picked for you', homeBadge: 'Personalized',
      complement: 'Complete the look', signupTitle: (d) => `Create an account, get ${d} off`, signupText: 'Save your favourites and get offers made for you.',
      email: 'Your email', signupCta: 'Create Account', welcome: (c) => `Welcome, ${c}! 🎉`,
      emailSubject: (c) => `${c}, picked just for you`, emailTitle: "We think you'll love these", emailCta: 'Shop Now', emailText: (c, k, d) => `Hi ${c}, your picks are still waiting. Use *${k}* for ${d} off.`,
      smsText: (b, c, k) => `${b}: ${c}, your favourites are waiting! Use ${k} for your discount.`, pushTitle: (c) => `${c}, new arrivals you'll love`,
      pushText: 'Discover picks made for you.', whatsappText: (c) => `Hi ${c} 👋 New picks just landed for the things you love.`, now: 'now', today: 'Today' },
  };
  function journey(cfg) {
    const S = setup(cfg, 'web'), J = S.L === TXT.tr ? JTXT.tr : JTXT.en;
    const val = (k, ...a) => { const v = cfg[k]; if (v != null && v !== '') return v; if (S.noOffer && S.NO[k]) return S.NO[k]; const d = J[k]; return typeof d === 'function' ? d(...a) : d; };
    const ALL = ['ad', 'browse', 'home', 'signup', 'channels'];
    let steps = (Array.isArray(cfg.steps) && cfg.steps.length ? cfg.steps : ALL).map((x) => String(x).toLowerCase().trim()).filter((x) => ALL.includes(x));
    if (!steps.length) steps = ALL;
    const chans = (Array.isArray(cfg.channels) && cfg.channels.length ? cfg.channels : ['email', 'sms', 'push']).map((x) => String(x).toLowerCase().trim()).filter((x) => ['email', 'sms', 'push', 'whatsapp'].includes(x)).slice(0, 3);
    const labels = Object.assign({}, J.labels, cfg.labels && typeof cfg.labels === 'object' && !Array.isArray(cfg.labels) ? cfg.labels : {});
    if (Array.isArray(cfg.labels)) steps.forEach((s, i) => { if (cfg.labels[i]) labels[s] = cfg.labels[i]; });
    const tags = (Array.isArray(cfg.tags) && cfg.tags.length ? cfg.tags : J.tags).slice(0, 4);
    const browseUrl = cfg.browse || cfg.products || cfg.site;
    const L = (dom, cls = '') => logo(dom, cls);
    const scr = S.scr;
    // captions
    scr.append(h(`<div class="sc-jcap" id="sc-cap"></div>`));
    steps.forEach((s, i) => scr.querySelector('#sc-cap').append(h(`<div class="sc-jchip" id="sc-c-${s}" data-uc-hidden><b>${i + 1}</b>${esc(labels[s])}</div>`)));
    // browse page capture (category) on top of the home capture
    if (steps.includes('browse')) scr.append(h(`<div class="uc-site sc-jbrowse" id="sc-browse" data-site="${esc(browseUrl)}" data-uc-hidden></div>`));
    scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    // 1. social ad on a phone
    scr.append(h(`<div class="sc-phone" id="sc-ad" data-uc-hidden><div class="scr">
      <div class="sc-ighead"><img data-uc-logo="instagram.com" alt="" class="sc-appic"><span>Instagram</span></div>
      <div class="sc-igpost"><div class="sc-igtop"><div class="sc-av uc-wlogo">${L(S.domain)}</div><div><b>${esc(S.name)}</b><small>${esc(J.sponsored)}</small></div><span class="dots">•••</span></div>
      <img class="sc-igimg" data-uc-product="0" alt=""><div class="sc-igcta" id="sc-adcta">${esc(val('adCta'))}<span>›</span></div>
      <div class="sc-igact">♡ &nbsp;💬 &nbsp;↗</div><div class="sc-igcap"><b>${esc(S.name)}</b> ${bold(val('adText'))}</div></div></div></div>`));
    // 2. learning panel
    scr.append(h(`<div class="sc-learn" id="sc-learn" data-uc-hidden><div class="t">✦ ${esc(val('learning'))}</div>${tags.map((x, i) => `<div class="tag" id="sc-tag${i}" data-uc-hidden>${esc(x)}</div>`).join('')}</div>`));
    // 3. personalized recommendations strip
    scr.append(h(`<div class="sc-recs" id="sc-recs" data-uc-hidden><div class="hd"><b>${esc(val('homeTitle'))}</b><span class="badge">✦ ${esc(val('homeBadge'))}</span></div>
      <div class="row">${[0, 1, 2, 3].map((i) => `<div class="card" id="sc-rc${i}"><img data-uc-product="${i}" alt=""><span data-uc-pname="${i}"></span>${i === 3 ? `<em>${esc(val('complement'))}</em>` : ''}</div>`).join('')}</div></div>`));
    // 4. sign-up modal
    scr.append(h(`<div class="uc-layer" id="sc-sign" data-uc-hidden><div class="ucp sc-signup"><div class="ucp-pad">${L(S.domain, 'sc-plogo')}
      <h2>${esc(val('signupTitle', S.discount))}</h2><p>${esc(val('signupText'))}</p>
      <div class="sc-field"><input id="sc-mail" placeholder="${esc(val('email'))}"></div><button class="cta" id="sc-sbtn">${esc(val('signupCta'))}</button>
      <div class="sc-ok" id="sc-ok" data-uc-hidden>${esc(val('welcome', S.customer))}</div></div></div></div>`));
    // 5. channels
    const mail = `${S.customer.toLowerCase().replace(/[^a-z]/g, '') || 'name'}@mail.com`;
    const panels = {
      email: emailPhone(S, val, J, 'sc-ch-email'),
      sms: `<div class="sc-phone sm" id="sc-ch-sms" data-uc-hidden><div class="scr sc-smsscr"><div class="who"><div class="sc-av uc-wlogo">${L(S.domain)}</div><b>${esc(S.name)}</b></div>
        <div class="day">${esc(J.today)}</div><div class="bub">${bold(val('smsText', S.name, S.customer, S.coupon))}</div></div></div>`,
      push: `<div class="sc-phone sm" id="sc-ch-push" data-uc-hidden><div class="scr sc-lock"><div class="clock">9:41</div>
        <div class="ucn-ios"><div class="ic light">${L(S.domain)}</div><div class="main"><div class="l1">${esc(S.name)}<span>${esc(J.now)}</span></div><div class="b"><b>${esc(val('pushTitle', S.customer))}</b> ${bold(val('pushText'))}</div></div><img class="thumb" data-uc-product="1" alt=""></div></div></div>`,
      whatsapp: `<div class="sc-phone sm" id="sc-ch-whatsapp" data-uc-hidden><div class="scr sc-lock"><div class="clock">9:41</div>
        <div class="ucn-ios"><div class="ic light"><img data-uc-logo="whatsapp.com" alt=""></div><div class="main"><div class="l1">${esc(S.name)}<span>${esc(J.now)}</span></div><div class="b">${bold(val('whatsappText', S.customer))}</div></div><img class="thumb" data-uc-product="2" alt=""></div></div></div>`,
    };
    const chWrap = h(`<div class="sc-chans" id="sc-chans" data-uc-hidden></div>`); chans.forEach((c) => chWrap.append(h(panels[c]))); scr.append(chWrap);

    if (!cfg.format) document.documentElement.dataset.format = 'mp4';
    const T = UC.timeline({ duration: 30, cursorStart: [900, 560] });
    let t = 0.3, prev = null;
    const cap = (s) => { if (prev) T.hide('#sc-c-' + prev, t, { dur: 0.2 }); T.show('#sc-c-' + s, t + 0.1, { anim: 'down', dur: 0.35 }); prev = s; };
    steps.forEach((s) => {
      cap(s);
      if (s === 'ad') {
        T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-ad', t + 0.2, { anim: 'up', dur: 0.5 });
        t += 3.0; T.tap('#sc-adcta', t, { travel: 0.8 });
        t += 0.4; T.hide('#sc-ad', t, { anim: 'fade', dur: 0.3 }).hide('#sc-dim', t, { dur: 0.3 }); t += 0.4;
      } else if (s === 'browse') {
        T.show('#sc-browse', t, { anim: 'fade', dur: 0.3 }).show('#sc-learn', t + 0.6, { anim: 'left', dur: 0.4 });
        T.move([300, 360], t + 1.0, 0.7).move([560, 420], t + 2.0, 0.7).move([820, 380], t + 3.1, 0.7);
        tags.forEach((_, i) => T.show('#sc-tag' + i, t + 1.2 + i * 0.8, { anim: 'pop', dur: 0.3 }));
        t += Math.max(4.0, 1.6 + tags.length * 0.8);
        T.hide('#sc-browse', t, { anim: 'fade', dur: 0.35 }).hide('#sc-learn', t, { anim: 'fade', dur: 0.3 }); t += 0.4;
      } else if (s === 'home') {
        T.show('#sc-recs', t + 0.2, { anim: 'up', dur: 0.5 });
        T.move([470, 560], t + 1.8, 0.8).cls('#sc-rc1', 'hov', t + 1.8, { until: t + 2.8 }).move([980, 560], t + 3.0, 0.8).cls('#sc-rc3', 'hov', t + 3.0);
        t += 4.2; T.hide('#sc-recs', t, { anim: 'fade', dur: 0.3 }); t += 0.3;
      } else if (s === 'signup') {
        T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-sign', t + 0.1, { anim: 'pop', dur: 0.45 });
        t += 1.2; T.tap('#sc-mail', t, { travel: 0.6 }); T.type('#sc-mail', mail, t + 0.2, { cps: 20 });
        t += 0.6 + mail.length / 20; T.tap('#sc-sbtn', t, { travel: 0.5 });
        t += 0.25; T.hide('#sc-sbtn', t, { dur: 0.15 }).show('#sc-ok', t + 0.1, { anim: 'pop', dur: 0.35 });
        t += 1.5; T.hide('#sc-sign', t, { anim: 'pop', dur: 0.3 }).hide('#sc-dim', t, { dur: 0.3 }); t += 0.3;
      } else if (s === 'channels') {
        T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-chans', t, { anim: 'none', dur: 0 });
        chans.forEach((c, i) => T.show('#sc-ch-' + c, t + 0.3 + i * 0.8, { anim: 'up', dur: 0.45 }));
        t += 0.6 + chans.length * 0.8 + 2.4;
      }
    });
    T.duration = t + 0.6; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Architect: the journey flow itself (web) ----------------
  // flow = "trigger:Cart abandoned|wait:1 hour|whatsapp|check:Purchased?|email|wait:1 day|push"
  // A "check:…" node splits: Yes → exit (converted), No → the rest of the flow continues.
  function architect(cfg) {
    const S = setup(cfg, 'web'), J0 = S.L === TXT.tr ? JTXT.tr : JTXT.en, TR = S.L === TXT.tr;
    if (!window.UCJ) throw new Error('UC.scene architect needs journey.js');
    const val = (k, ...a) => { const v = cfg[k]; if (v != null && v !== '') return v; if (S.noOffer && S.NO[k]) return S.NO[k]; const d = J0[k]; return typeof d === 'function' ? d(...a) : d; };
    // Insider Architect module catalogue (exact names, colours by kind, icons from journey.js)
    const MOD = {
      'on event': ['starter', 'event'], 'on website event': ['starter', 'website'], 'on website visit': ['starter', 'website'], 'user website action': ['starter', 'website'],
      'on past behavior': ['starter', 'past'], 'on attribute change': ['starter', 'attribute'], 'on back in stock': ['starter', 'backinstock'],
      'on price drop': ['starter', 'pricedrop'], 'on dynamic date': ['starter', 'date'],
      'wait for some time': ['wait', 'clock'], 'wait for event': ['wait', 'interaction'], 'wait for attribute': ['wait', 'attribute'],
      'wait until a time slot': ['wait', 'slot'], 'wait until dynamic time': ['wait', 'dyntime'],
      'on-site': ['channel', 'onsite', 'onsite'], 'email': ['channel', 'email', 'email'], 'sms': ['channel', 'sms', 'sms'], 'whatsapp': ['channel', 'whatsapp', 'whatsapp'],
      'app push': ['channel', 'apppush', 'push'], 'inapp': ['channel', 'inapp', 'inapp'], 'web push': ['channel', 'webpush', 'webpush'], 'call an api': ['channel', 'api', null],
      'facebook': ['channel', 'facebook', 'ad'], 'instagram': ['channel', 'instagram', 'ad'], 'google ads': ['channel', 'googleads', 'ad'],
      'youtube ads': ['channel', 'googleads', 'ad'], 'tiktok ads': ['channel', 'googleads', 'ad'],
      'check conditions': ['check', 'conditions'], 'check attribute': ['check', 'conditions'], 'check reachability': ['check', 'reach'],
      'check interaction': ['check', 'interaction'], 'check api response': ['check', 'api'],
      'a/b split': ['ab', 'split'], 'next best channel': ['nbc', 'nbc'],
      'update contact list': ['action', 'segment'], 'update user attribute': ['action', 'tag'], 'update static segment': ['action', 'segment'],
    };
    const ALIAS = { trigger: 'on event', start: 'on event', wait: 'wait for some time', check: 'check conditions', if: 'check conditions', split: 'a/b split',
      onsite: 'on-site', 'on site': 'on-site', push: 'app push', apppush: 'app push', webpush: 'web push', 'in-app': 'inapp', 'in app': 'inapp', api: 'call an api',
      ab: 'a/b split', 'a/b': 'a/b split', nbc: 'next best channel', reachability: 'check reachability', interaction: 'check interaction' };
    const DISPLAY = { 'wait for some time': 'Wait for Some Time', 'wait for event': 'Wait for Event', 'wait for attribute': 'Wait for Attribute',
      'wait until a time slot': 'Wait Until a Time Slot', 'wait until dynamic time': 'Wait Until Dynamic Time', 'on back in stock': 'On Back in Stock',
      'call an api': 'Call an API', 'check api response': 'Check API Response', 'a/b split': 'A/B Split', 'on-site': 'On-Site', 'inapp': 'InApp',
      'sms': 'SMS', 'whatsapp': 'WhatsApp', 'tiktok ads': 'TikTok Ads', 'youtube ads': 'Youtube Ads' };
    const NICE = (k) => DISPLAY[k] || k.replace(/(^|\s)(\w)/g, (m, a, c) => a + c.toUpperCase());
    let raw = Array.isArray(cfg.flow) ? cfg.flow : String(cfg.flow || '').split('|');
    raw = raw.map((x) => String(x).trim()).filter(Boolean);
    if (!raw.length) raw = ['On Event:' + (TR ? 'Sepeti terk etti' : 'Cart Abandoned'), 'Wait for Some Time:' + (TR ? '1 Saat' : '1 Hour'), 'WhatsApp', 'Check Conditions:' + (TR ? 'Satın aldı mı?' : 'Purchased?'), 'Email', 'Wait for Some Time:' + (TR ? '1 Gün' : '1 Day'), 'App Push'];
    const EX = { conv: TR ? 'Dönüştü ✓' : 'Converted ✓', unreach: TR ? 'Ulaşılamadı' : 'Not Reachable', ctrl: TR ? 'Kontrol grubu' : 'Control group', out: TR ? 'Journey\'den çıkar' : 'Exits the journey' };
    let n = 0; const mk = (o) => Object.assign({ id: 'n' + (n++) }, o);
    const exitNode = (label) => mk({ kind: 'action', icon: 'check', label, sub: EX.out, t: 'exit' });
    const node = (tok) => {
      const i = tok.indexOf(':'); let k = (i < 0 ? tok : tok.slice(0, i)).trim().toLowerCase().replace(/\s+/g, ' '); const sub = i < 0 ? '' : tok.slice(i + 1).trim();
      k = ALIAS[k] || k; const m = MOD[k];
      if (!m) return mk({ kind: 'action', icon: 'business', label: tok.slice(0, i < 0 ? undefined : i).trim(), sub, t: 'action' });
      const short = sub.replace(/\(\s*(?:button|buton|cta)\s*:[^)]*\)/i, '').trim();
      const o = mk({ kind: m[0], icon: m[1], label: NICE(k), sub: short.length > 30 ? short.slice(0, 28).trim() + '…' : short, full: sub, t: m[0], key: k, mockType: m[2] || null });
      if (o.t === 'channel' && m[2] && m[2] !== 'ad') o.chip = 'On Send';
      return o;
    };
    // build the tree; branching modules choose which branch the flow (and the customer) continues on
    let root = null, tail = null, attach = null; const main = [];
    const link = (it) => { if (!root) root = it; else attach(it); };
    raw.forEach((tok) => {
      const it = node(tok); link(it); main.push(it);
      if (it.t === 'check') {
        let cont, other;
        if (it.key === 'check reachability') { cont = { label: 'Reachable', tone: 'ok' }; other = { label: 'Not Reachable', tone: 'bad', next: exitNode(EX.unreach) }; it.branches = [cont, other]; }
        else if (it.key === 'check interaction') { other = { label: 'On Click', tone: 'ok', next: exitNode(EX.conv) }; cont = { label: 'Not Matching', tone: 'bad' }; it.branches = [other, cont]; }
        else if (it.key === 'check api response') { cont = { label: 'Condition 1', tone: 'ok' }; other = { label: 'Not Matching', tone: 'bad', next: exitNode(EX.out) }; it.branches = [cont, other]; }
        else { other = { label: 'Condition 1', tone: 'ok', next: exitNode(EX.conv) }; cont = { label: 'Not Matching', tone: 'bad' }; it.branches = [other, cont]; }
        it.contLabel = cont.label; attach = (x) => { cont.next = x; };
      } else if (it.t === 'ab') {
        const A = { label: 'A 50%', tone: 'a' }, Bb = { label: 'B 50%', tone: 'b', next: exitNode(EX.ctrl) }; it.branches = [A, Bb]; it.contLabel = 'A 50%'; attach = (x) => { A.next = x; };
      } else if (it.t === 'nbc') {
        const chs = (it.sub || 'Email - SMS - WhatsApp').split(/\s*[-,/]\s*/).filter(Boolean).slice(0, 3);
        const tones = ['a', 'b', 'c'], leaves = chs.map((c) => node(c));
        it.branches = leaves.map((lf, j) => ({ label: 'Channel ' + 'ABC'[j], tone: tones[j], next: lf }));
        it.contLabel = 'Channel A'; main.push(leaves[0]); const first = leaves[0]; attach = (x) => { first.next = x; };
      } else attach = (x) => { it.next = x; };
      tail = it;
    });
    if (tail && tail.branches) tail.branches.forEach((b) => { if (b.next === undefined) b.next = null; });

    const panel = (it, i) => {
      const id = 'sc-m' + i;
      if (it.ch === 'email') return emailPhone(S, val, J0, id, 'sc-amock');
      if (it.ch === 'sms') return `<div class="sc-phone sm sc-amock" id="${id}" data-uc-hidden><div class="scr sc-smsscr"><div class="who"><div class="sc-av uc-wlogo">${logo(S.domain)}</div><b>${esc(S.name)}</b></div><div class="day">${esc(J0.today)}</div><div class="bub">${bold(val('smsText', S.name, S.customer, S.coupon))}</div></div></div>`;
      if (it.ch === 'whatsapp') return `<div class="sc-phone sm sc-amock" id="${id}" data-uc-hidden><div class="scr sc-lock"><div class="clock">9:41</div><div class="ucn-ios"><div class="ic light"><img data-uc-logo="whatsapp.com" alt=""></div><div class="main"><div class="l1">${esc(S.name)}<span>${esc(J0.now)}</span></div><div class="b">${bold(val('whatsappText', S.customer))}</div></div><img class="thumb" data-uc-product="0" alt=""></div></div></div>`;
      if (it.ch === 'webpush') return `<div class="ucn-web sc-amock sc-awp" id="${id}" data-uc-hidden><div class="top"><span class="chrome"></span>Google Chrome · ${esc(S.domain)}</div><div class="row"><div class="ic light">${logo(S.domain)}</div><div><div class="t">${esc(val('pushTitle', S.customer))}</div><div class="b">${bold(val('pushText'))}</div></div></div><img class="hero" data-uc-product="1" alt=""></div>`;
      if (it.ch === 'ad') { const plat = { facebook: 'facebook.com', instagram: 'instagram.com', 'google ads': 'google.com', 'youtube ads': 'youtube.com', 'tiktok ads': 'tiktok.com' }[it.key] || 'instagram.com';
        return `<div class="sc-phone sm sc-amock" id="${id}" data-uc-hidden><div class="scr"><div class="sc-ighead"><img data-uc-logo="${plat}" alt="" class="sc-appic"><span>${esc(it.label)}</span></div><div class="sc-igpost"><div class="sc-igtop"><div class="sc-av uc-wlogo">${logo(S.domain)}</div><div><b>${esc(S.name)}</b><small>${esc(J0.sponsored)}</small></div></div><img class="sc-igimg" data-uc-product="0" alt=""><div class="sc-igcta">${esc(val('adCta'))}<span>›</span></div><div class="sc-igcap"><b>${esc(S.name)}</b> ${bold(val('adText'))}</div></div></div></div>`; }
      if (it.ch === 'onsite' || it.ch === 'inapp') {
        // message text: onsiteTitle / inappTitle → the node's own detail → a default; "(Button: X)" in the detail becomes the button
        let detail = String(it.full || it.sub || ''), btn = '';
        const bm = detail.match(/\(\s*(?:button|buton|cta)\s*:\s*([^)]+)\)/i); if (bm) { btn = bm[1].trim(); detail = detail.replace(bm[0], '').trim(); }
        const TRx = S.L === TXT.tr;
        const title = (it.ch === 'inapp' ? cfg.inappTitle : null) || cfg.onsiteTitle || (detail.length > 3 ? detail : '') || (S.noOffer ? (TRx ? 'Yardıma mı ihtiyacın var? Buradayız.' : 'Need a hand? We are here to help.') : val('signupTitle', S.discount));
        const cta = (it.ch === 'inapp' ? cfg.inappCta : null) || cfg.onsiteCta || btn || (S.noOffer ? (TRx ? 'Devam et' : 'Continue') : (TRx ? 'Kodu kullan' : 'Use code'));
        const code = S.noOffer ? '' : `<div class="sc-code">${esc(S.coupon)}</div>`;
        const card = `<div class="mfest"></div><div class="ucp-pad">${logo(S.domain, 'sc-plogo')}<h2 class="${title.length > 60 ? 'long' : ''}">${bold(title)}</h2>${code}<button class="cta">${esc(cta)}</button></div>`;
        if (/concierge|assistant|agent one|\bchat|asistan|sohbet|support agent/i.test(title + ' ' + (it.full || ''))) {
          const qr = (Array.isArray(cfg.quick) ? cfg.quick : (TRx ? ['Oda müsaitliği', 'Kahvaltı', 'Otopark'] : ['Check availability', 'Ask about breakfast', 'Parking'])).slice(0, 3);
          const greet = cfg.greeting || (TRx ? 'Merhaba! Size nasıl yardımcı olabilirim?' : 'Hi! How can I help you today?');
          return `<div class="sc-amock sc-achat" id="${id}" data-uc-hidden><div class="hd"><span class="av">${logo(S.domain)}</span><div><b>${bold(title)}</b><small>${TRx ? 'Genellikle hemen yanıt verir' : 'Usually replies instantly'}</small></div></div>
            <div class="bd"><div class="msg">${bold(greet)}</div><div class="qr">${qr.map((q) => `<span>${esc(q)}</span>`).join('')}</div></div>
            <div class="ft"><span>${esc(cfg.placeholder || (TRx ? 'Mesajını yaz…' : 'Type a message…'))}</span><i>➤</i></div></div>`;
        }
        if (it.ch === 'inapp') return `<div class="sc-phone sm sc-amock\" id="${id}" data-uc-hidden><div class="scr sc-inapp"><div class="bar"><b>${esc(S.name)}</b></div><div class="ghost"><i></i><i></i><i></i></div><div class="ucp sc-iam">${card}</div></div></div>`;
        return `<div class="ucp sc-amock sc-aon" id="${id}" data-uc-hidden>${card}</div>`;
      }
      return `<div class="sc-phone sm sc-amock" id="${id}" data-uc-hidden><div class="scr sc-lock"><div class="clock">9:41</div><div class="ucn-ios"><div class="ic light">${logo(S.domain)}</div><div class="main"><div class="l1">${esc(S.name)}<span>${esc(J0.now)}</span></div><div class="b"><b>${esc(val('pushTitle', S.customer))}</b> ${bold(val('pushText'))}</div></div><img class="thumb" data-uc-product="1" alt=""></div></div></div>`;
    };
    const panelFor = (it, i) => panel(it, i);
    // A single channel and no starter (e.g. an Email-only or SMS-only use case): show that message on its own,
    // centred over the site, instead of a one-node Architect canvas.
    if (main.length === 1 && main[0].t === 'channel' && main[0].mockType) {
      const it = main[0]; it.ch = it.mockType;
      S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
      const tmp = document.createElement('div'); tmp.innerHTML = panelFor(it, 0); const el = tmp.firstElementChild; el.classList.add('sc-solo'); S.scr.append(el);
      if (cfg.kpi) S.scr.append(h(`<div class="sc-kpi" id="sc-kpi" data-uc-hidden>🎯 ${esc(cfg.kpi)}</div>`));
      if (!cfg.format) document.documentElement.dataset.format = 'gif';
      const T = UC.timeline({ duration: 10, cursorStart: [1100, 640] });
      let t = 0.6; T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-m0', t + 0.1, { anim: 'up', dur: 0.5 });
      const btn = el.querySelector('.mbtn, .sc-igcta, .ucn-ios, .bub');
      if (btn) { btn.id = btn.id || 'sc-solo-cta'; t += 3.2; T.tap('#' + btn.id, t, { travel: 0.9 }); }
      if (cfg.kpi) T.show('#sc-kpi', t + 0.6, { anim: 'pop', dur: 0.4 });
      T.duration = t + 2.4; window.__UC_DURATION = T.duration; return T;
    }
    const scr = S.scr;
    scr.append(h(`<div class="sc-arch" id="sc-arch"><div class="sc-archhd"><span class="dot"></span><b>Architect</b><span class="nm">${esc(cfg.title || (TR ? 'Müşteri yolculuğu' : 'Customer journey'))}</span></div></div>`));
    const host = scr.querySelector('#sc-arch');
    const Jb = UCJ.build(host, root, { x: 24, y: 72, maxW: 590, maxH: 630 });
    { const w = Jb.spec._w * Jb.scale; Jb.x = Math.max(24, Math.round((640 - w) / 2)); Jb.canvas.style.left = Jb.x + 'px'; }   // centre the flow in the panel
    // channel mockups on the right, over the real site
    scr.append(h(`<div class="uc-dim sc-adim" id="sc-dim" data-uc-hidden></div>`));
    const chans = main.filter((it) => it.t === 'channel' && it.mockType);
    chans.forEach((it, i) => { it.ch = it.mockType; it.mock = 'sc-m' + i; scr.append(h(panel(it, i))); });
    if (cfg.kpi) scr.append(h(`<div class="sc-kpi" id="sc-kpi" data-uc-hidden>🎯 ${esc(cfg.kpi)}</div>`));

    const T = UC.timeline({ duration: 60, cursorStart: [1180, 680] });
    if (!cfg.format) document.documentElement.dataset.format = 'mp4';
    let t = UCJ.animateBuild(T, Jb, 0, 0.2) + 0.4;
    const P = UCJ.persona(Jb, { name: S.customer, initial: S.customer[0], color: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#e8462b' });
    const walk = [[main[0].id, t]]; T.show('#sc-dim', t, { anim: 'fade', dur: 0.4 });
    let prevMock = null;
    if (main[0].mock) {   // the flow starts with a channel (e.g. an on-site concierge chat): show its message first
      UCJ.active(T, Jb, main[0].id, t, t + 2.8);
      T.show('#' + main[0].mock, t + 0.2, { anim: 'up', dur: 0.45 });
      UCJ.link(T, Jb, main[0].id, 'right', [820, 380], t + 0.3, { dur: 0.6 });
      prevMock = main[0].mock; t += 2.8;
    }
    UCJ.check(T, Jb, main[0].id, t + 0.3);
    main.slice(1).forEach((it) => {
      t += it.mock ? 1.2 : 1.0; walk.push([it.id, t]);
      UCJ.active(T, Jb, it.id, t - 0.1, t + (it.mock ? 2.6 : 0.8));
      if (it.mock) {
        if (prevMock) T.hide('#' + prevMock, t - 0.2, { anim: 'fade', dur: 0.25 });
        const box = { x: 980, y: 380 };
        T.show('#' + it.mock, t, { anim: 'up', dur: 0.45 });
        UCJ.link(T, Jb, it.id, 'right', [box.x - 160, box.y], t + 0.1, { dur: 0.6 });
        prevMock = it.mock; t += 2.4;
      }
      if (it.contLabel) UCJ.pill(T, Jb, it.id, it.contLabel + ' →', t + 0.3, { tone: /Not|B 50/.test(it.contLabel) ? 'bad' : 'ok', side: 'right', until: t + 1.2 });
      UCJ.check(T, Jb, it.id, t + 0.4);
    });
    UCJ.walk(T, Jb, P, walk);
    t += 0.8;
    if (cfg.kpi) T.show('#sc-kpi', t, { anim: 'pop', dur: 0.4 });
    T.duration = t + 2.2; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Smart Recommender (web or mobile) ----------------
  // widget = alsolike (default) | complementary | viewed | bundle | search
  // The page scrolls down to the recommendation strip, which then works: swipe, add to cart, tick a bundle, search.
  const RTXT = {
    tr: { alsolike: 'Bunları da beğenebilirsin', complementary: 'Kombini tamamla', viewed: 'Bunu görüntüleyenler bunlara da baktı', bundle: 'Birlikte sıkça alınanlar',
      search: 'Senin için sıralanan sonuçlar', pill: 'Sana özel', add: 'Sepete Ekle', added: '✓ Eklendi', bundleCta: (n) => `${n} ürünü birlikte sepete ekle`,
      bundleSave: (d) => `Birlikte alana ${d} indirim`, total: (n) => `${n} ürün için toplam`, query: 'spor ayakkabı', searchPh: 'Ürün, kategori veya marka ara',
      results: 'Sana özel sıralandı', toast: 'Sepetine eklendi' },
    en: { alsolike: 'You may also like', complementary: 'Complete the look', viewed: 'Customers who viewed this also viewed', bundle: 'Frequently bought together',
      search: 'Results ranked for you', pill: 'Picked for you', add: 'Add to cart', added: '✓ Added', bundleCta: (n) => `Add all ${n} to cart`,
      bundleSave: (d) => `${d} off when bought together`, total: (n) => `Total for ${n} items`, query: 'running shoes', searchPh: 'Search products, categories, brands',
      results: 'Personalized ranking', toast: 'Added to your cart' },
  };
  const parsePrice = (p) => { const m = String(p).replace(/[^\d.,]/g, ''); if (!m) return NaN; const n = /,\d{1,2}$/.test(m) ? m.replace(/\./g, '').replace(',', '.') : m.replace(/,/g, ''); return parseFloat(n); };
  function recommender(cfg) {
    const S = setup(cfg), R = S.L === TXT.tr ? RTXT.tr : RTXT.en, M = S.mobile;
    const val = (k, ...a) => { const v = cfg[k]; if (v != null && v !== '') return v; const d = R[k]; return typeof d === 'function' ? d(...a) : d; };
    const w = String(cfg.widget || 'alsolike').toLowerCase();
    const kind = /bundle|together|fbt/.test(w) ? 'bundle' : /search/.test(w) ? 'search' : /compl/.test(w) ? 'complementary' : /view/.test(w) ? 'viewed' : 'alsolike';
    const prices = Array.isArray(cfg.prices) ? cfg.prices : [];
    const labels = Array.isArray(cfg.labels) ? cfg.labels : [];
    const card = (i, btn = true) => `<div class="sc-rcard" id="sc-r${i}"><div class="im"><img data-uc-product="${i}" alt=""></div><div class="nm" data-uc-pname="${i}">${esc(labels[i] || '')}</div>${prices[i] ? `<div class="pr">${esc(prices[i])}</div>` : ''}${btn ? `<button id="sc-ra${i}">${esc(val('add'))}</button>` : ''}</div>`;
    const site = S.scr.querySelector('.uc-site');
    let body = '';
    if (kind === 'bundle') {
      const items = [0, 1, 2].map((i) => `<div class="sc-bitem" id="sc-b${i}"><div class="im"><img data-uc-product="${i}" alt=""><span class="ck" id="sc-ck${i}" data-uc-hidden>✓</span></div><div class="nm" data-uc-pname="${i}"></div>${prices[i] ? `<div class="pr">${esc(prices[i])}</div>` : ''}</div>`);
      const nums = prices.slice(0, 3).map(parsePrice); const sum = nums.length === 3 && nums.every((x) => !isNaN(x)) ? nums.reduce((a, b) => a + b, 0) : null;
      const cur = prices[0] ? String(prices[0]).replace(/[\d.,\s]/g, '').trim() : '';
      const fmt = (x) => { const tr = /,\d{1,2}\b/.test(String(prices[0])); const s = x.toFixed(2); const [i, d] = s.split('.'); const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, tr ? '.' : ','); return (tr ? g + ',' + d : g + '.' + d); };
      const total = sum != null ? (String(prices[0]).trim().match(/^[^\d]/) ? cur + fmt(sum) : fmt(sum) + ' ' + cur) : null;
      body = `<div class="sc-bundle">${items.join('<div class="plus">+</div>')}<div class="sc-bsum"><div class="lb">${esc(val('total', 3))}</div>${total ? `<div class="tot">${esc(total)}</div>` : ''}<div class="save">${esc(val('bundleSave', S.discount))}</div><button id="sc-badd">${esc(val('bundleCta', 3))}</button></div></div>`;
    } else if (kind === 'search') {
      body = `<div class="sc-sgrid">${[0, 1, 2, 3].map((i) => card(i, false)).join('')}</div>`;
    } else {
      body = `<div class="sc-rtrack-wrap"><div class="sc-rtrack" id="sc-track">${[0, 1, 2, 3, 4, 5].map((i) => card(i)).join('')}</div></div>`;
    }
    const title = cfg.title || val(kind);
    if (kind === 'search') {
      S.scr.append(h(`<div class="sc-sbar" id="sc-sbar"><span>⌕</span><input id="sc-q" placeholder="${esc(val('searchPh'))}"></div>`));
      S.scr.append(h(`<div class="sc-spanel" id="sc-sp" data-uc-hidden><div class="hd"><b>${esc(title)}</b><span class="pill">✦ ${esc(val('results'))}</span></div>${body}</div>`));
    } else {
      S.scr.append(h(`<div class="sc-rec ${M ? 'm' : ''}" id="sc-rec"><div class="hd"><b>${esc(title)}</b><span class="pill">✦ ${esc(val('pill'))}</span></div>${body}</div>`));
    }
    S.scr.append(h(`<div class="ucb-toast sc-toast" id="sc-toast" data-uc-hidden><img data-uc-product="${kind === 'bundle' ? 0 : 2}" alt=""><div><b>${esc(val('toast'))}</b></div></div>`));
    if (site) site.id = 'sc-site';

    const T = UC.timeline({ duration: 20, cursorStart: M ? null : [980, 300], cursor: M ? 'tap' : undefined });
    const H = M ? 440 : 360, hh = M ? 844 : 720;
    let t = 0.8;
    if (kind === 'search') {
      t += 0.2; T.tap('#sc-q', t, { travel: 0.6 }); const q = val('query'); T.type('#sc-q', q, t + 0.2, { cps: 14 });
      t += 0.4 + q.length / 14; T.show('#sc-sp', t, { anim: 'up', dur: 0.4 });
      [0, 1, 2, 3].forEach((i) => T.show('#sc-r' + i, t + 0.2 + i * 0.15, { anim: 'up', dur: 0.3 }));
      t += 2.2; T.tap('#sc-r0', t, { travel: 0.7 });
      t += 0.8;
    } else {
      // scroll the page so the recommendation strip comes into view
      T.tween('#sc-site', 'transform', 0, H, t, 1.0, { fmt: (v) => `translateY(${-v}px)` });
      T.tween('#sc-rec', 'transform', 0, H, t, 1.0, { fmt: (v) => `translateY(${-v}px)` });
      t += 1.2;
      if (kind === 'bundle') {
        [0, 1, 2].forEach((i) => T.show('#sc-ck' + i, t + 0.5 + i * 0.5, { anim: 'pop', dur: 0.3 }));
        T.tap('#sc-b1 .im', t + 1.0, { travel: 0.7, press: false }).tap('#sc-b2 .im', t + 1.5, { travel: 0.4, press: false });
        t += 3.0; T.tap('#sc-badd', t, { travel: 0.7 }).text('#sc-badd', esc(val('added')), t + 0.15).cls('#sc-badd', 'ok', t + 0.15);
      } else {
        T.move(M ? [200, hh - H + 150] : [520, hh - H + 170], t + 0.8, 0.7).cls('#sc-r1', 'hov', t + 0.8, { until: t + 1.6 });
        const step = M ? 160 : 226;
        t += 1.8; T.scrollX('#sc-track', step * 2, t, 0.8);
        if (M) T.taps.push({ target: [300, hh - H + 150], at: t + 0.1 });
        t += 1.4; T.tap('#sc-ra3', t, { travel: 0.7 }).text('#sc-ra3', esc(val('added')), t + 0.15).cls('#sc-ra3', 'ok', t + 0.15);
      }
      t += 0.5; T.show('#sc-toast', t, { anim: 'up', dur: 0.35 });
    }
    T.duration = t + 2.0; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Clicker Game (Web Templates gamification) ----------------
  // Content page with lead form → 3-2-1 → timed tapping on a target (timer + click counter) → success with coupon.
  const CTXT = {
    tr: { kicker: 'OYUN ZAMANI', title: 'Hedefi patlat!', text: (s, g) => `${s} saniyede ${g} kez dokun, ödülünü kap!`, emailPh: 'E-posta adresin',
      consent: 'Kampanyalardan haberdar olmak istiyorum', cta: 'HADİ OYNAYALIM', seconds: 'Saniye', clicks: 'Tıklama', feedback: 'Devam et!',
      hint: (s, g) => `${s} saniyede ${g} kez dokun.`, successTitle: 'Başardın! 🎉', successText: (d) => `${d} indirim kodun açıldı.`, shopCta: 'ALIŞVERİŞE BAŞLA', copied: 'Kopyalandı ✓' },
    en: { kicker: 'GAME TIME', title: 'Pop the target!', text: (s, g) => `Hit it ${g} times in ${s} seconds and unlock your reward!`, emailPh: 'Your email',
      consent: 'I want to hear about offers', cta: "LET'S PLAY", seconds: 'Seconds', clicks: 'Clicks', feedback: 'Keep going!',
      hint: (s, g) => `Hit it ${g} times in ${s} seconds.`, successTitle: 'You did it! 🎉', successText: (d) => `Your ${d} code is unlocked.`, shopCta: 'SHOP NOW', copied: 'Copied ✓' },
  };
  function clicker(cfg) {
    const S = setup(cfg), C = S.L === TXT.tr ? CTXT.tr : CTXT.en, M = S.mobile;
    const val = (k, ...a) => { const v = cfg[k]; if (v != null && v !== '') return v; const d = C[k]; return typeof d === 'function' ? d(...a) : d; };
    const secs = Math.max(5, Math.min(30, +cfg.seconds || 10)), goal = Math.max(8, Math.min(30, +cfg.goal || 20));
    const tgt = cfg.target || '🎯', isImg = /^https?:/.test(String(tgt));
    const target = (cls, id) => isImg ? `<img class="${cls}" ${id ? `id="${id}"` : ''} src="${esc(imgUrl(tgt))}" alt="">` : `<div class="${cls} emo" ${id ? `id="${id}"` : ''}>${esc(tgt)}</div>`;
    const mail = `${S.customer.toLowerCase().replace(/[^a-z]/g, '') || 'name'}@mail.com`;
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="uc-layer" id="sc-lay" data-uc-hidden><div class="sc-game${M ? ' m' : ''}" id="sc-game">
      <div class="x">✕</div>
      <div class="pg" id="sc-p1">${target('tg-s')}<div class="kick">${esc(val('kicker'))}</div><h2>${esc(val('title'))}</h2><p>${bold(val('text', secs, goal))}</p>
        <input id="sc-mail" placeholder="${esc(val('emailPh'))}"><label class="cons"><span class="box" id="sc-box"></span>${esc(val('consent'))}</label>
        <button class="go" id="sc-go">${esc(val('cta'))}</button></div>
      <div class="pg" id="sc-p2" data-uc-hidden><div class="hud"><div><b class="n" id="sc-tm"><span data-cd="s">${secs}</span></b><small>⏱ ${esc(val('seconds'))}</small></div>
        <div class="r"><b class="n" id="sc-cl">0</b><small>🏆 ${esc(val('clicks'))}</small></div></div>
        <div class="arena">${target('tg', 'sc-tg')}<div class="cd" id="sc-cd" data-uc-hidden>3</div><div class="fb" id="sc-fb" data-uc-hidden>${esc(val('feedback'))}</div></div>
        <p class="hint">${esc(val('hint', secs, goal))}</p></div>
      <div class="pg" id="sc-p3" data-uc-hidden>${target('tg-s pop')}<h2>${esc(val('successTitle'))}</h2><p>${bold(val('successText', S.discount))}</p>
        <div class="ucp-coupon"><div class="code">${esc(S.coupon)}</div><button id="sc-copy">${esc(TXT[S.L === TXT.tr ? 'tr' : 'en'].popup.copy)}</button></div>
        <button class="go" id="sc-shop">${esc(val('shopCta'))}</button></div>
      <div class="ucp-confetti" id="sc-conf"></div></div></div>`));
    const conf = S.scr.querySelector('#sc-conf'), color = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#e8772e';
    [color, '#f5b700', '#2e9e5b', '#e03a3a', '#ffffff'].forEach(() => {});
    for (let i = 0; i < 34; i++) { const c = document.createElement('i'); c.style.left = (3 + (i * 37) % 94) + '%'; c.style.background = [color, '#f5b700', '#2e9e5b', '#e03a3a', '#ffffff'][i % 5]; conf.appendChild(c); }

    const T = UC.timeline({ duration: 30, cursorStart: M ? null : [900, 560] });
    const tw = (sel, from, to, at, dur) => T.tween(sel, 'scale', from, to, at, dur, { fmt: (v) => String(v), ease: 'out' });
    let t = 0.8;
    T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-lay', t, { anim: 'pop', dur: 0.45 });
    t += 1.4; T.tap('#sc-mail', t, { travel: 0.7 }); T.type('#sc-mail', mail, t + 0.2, { cps: 20 });
    t += 0.5 + mail.length / 20; T.tap('#sc-box', t, { travel: 0.4 }).cls('#sc-box', 'on', t + 0.1);
    t += 0.7; T.tap('#sc-go', t, { travel: 0.5 });
    t += 0.3; T.hide('#sc-p1', t, { dur: 0.2 }).show('#sc-p2', t + 0.2, { anim: 'fade', dur: 0.3 });
    // 3-2-1
    const c0 = t + 0.4; T.show('#sc-cd', c0, { anim: 'pop', dur: 0.2 }).text('#sc-cd', '2', c0 + 0.5).text('#sc-cd', '1', c0 + 1.0).hide('#sc-cd', c0 + 1.45, { dur: 0.1 });
    const g0 = c0 + 1.5; T.countdown('#sc-tm', secs, { at: g0 });
    // rapid taps on the target (compressed: the goal is reached in ~3.6 s of real time)
    const gap = 3.6 / goal;
    for (let i = 1; i <= goal; i++) {
      const at = g0 + 0.2 + (i - 1) * gap;
      T.tap('#sc-tg', at, { travel: i === 1 ? 0.5 : 0.04, press: false });
      tw('#sc-tg', 0.9, 1, at, Math.min(0.16, gap * 0.9));
      T.text('#sc-cl', String(i), at + 0.02);
    }
    T.show('#sc-fb', g0 + 0.2 + goal * gap * 0.45, { anim: 'pop', dur: 0.2 }).hide('#sc-fb', g0 + 0.2 + goal * gap * 0.75, { dur: 0.2 });
    t = g0 + 0.2 + goal * gap + 0.15;
    T.hide('#sc-tg', t, { anim: 'pop', dur: 0.3 });
    t += 0.35; T.hide('#sc-p2', t, { dur: 0.15 }).show('#sc-p3', t + 0.15, { anim: 'pop', dur: 0.4 }).show('#sc-conf', t + 0.15, { anim: 'none', dur: 0 });
    [...conf.children].forEach((c, i) => { const x0 = (i % 7 - 3) * 14, rot = (i * 47) % 360, d = (i % 6) * 0.05;
      T.tween(c, 'transform', 0, 1, t + 0.2 + d, 2.2, { ease: 'linear', fmt: (p) => `translate(${x0 * p}px, ${p * 560}px) rotate(${rot + p * 540}deg)` }); });
    t += 1.9; T.tap('#sc-copy', t, { travel: 0.6 }).text('#sc-copy', esc(val('copied')), t + 0.15).cls('#sc-copy', 'ok', t + 0.15);
    t += 1.2; T.tap('#sc-shop', t, { travel: 0.5 });
    T.duration = t + 1.6; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Product badges (Web Templates / Onsite Experiment + Data Match) ----------------
  // A clean store window over the real site: product cards get their badges (only eligible products), a badge
  // explains itself on hover, then the product page shows the badge with its explanation next to Add to cart.
  const BTXT = {
    tr: { badges: ['🌱 Sorumlu Kaynaklı', '♻️ Geri Dönüştürülmüş', '🐰 Hayvan Deneysiz'], why: ['Doğrulanmış tedarik standartlarımıza göre seçilmiş malzemelerle üretildi.',
      'Geri dönüştürülmüş malzemeler kullanılarak üretildi.', 'Hiçbir aşamasında hayvanlar üzerinde test edilmedi.'], search: 'Ara', cart: 'Sepet', add: 'Sepete Ekle', added: '✓ Sepete eklendi',
      verified: 'Doğrulanmış ürün özelliği' },
    en: { badges: ['🌱 Responsibly Sourced', '♻️ Recycled Materials', '🐰 Cruelty-Free'], why: ['Made with materials selected according to our verified sourcing standards.',
      'Made using recycled materials.', 'Never tested on animals at any stage.'], search: 'Search', cart: 'Cart', add: 'Add to cart', added: '✓ Added to cart',
      verified: 'Verified product attribute' },
  };
  function badges(cfg) {
    const S = setup(cfg), B = S.L === TXT.tr ? BTXT.tr : BTXT.en, M = S.mobile;
    const list = (k) => (Array.isArray(cfg[k]) && cfg[k].length ? cfg[k] : B[k]);
    const bl = list('badges').slice(0, 3), why = Array.isArray(cfg.why) && cfg.why.length ? cfg.why : (cfg.badgeText ? [cfg.badgeText] : B.why);
    const prices = Array.isArray(cfg.prices) ? cfg.prices : [];
    const n = M ? 4 : 4, eligible = Math.min(bl.length, n - 1);   // the last card stays without a badge (not in the matched list)
    const bc = cfg.badgeColor ? (/^#/.test(cfg.badgeColor) ? cfg.badgeColor : '#' + cfg.badgeColor) : '#c6f26b';
    document.documentElement.style.setProperty('--badge', bc);
    const cards = Array.from({ length: n }, (_, i) => `<div class="sc-bcard" id="sc-c${i}"><div class="im"><img data-uc-product="${i}" alt="">
      ${i < eligible ? `<span class="sc-badge" id="sc-bd${i}" data-uc-hidden>${esc(bl[i])}</span>` : ''}</div>
      <div class="nm" data-uc-pname="${i}"></div>${prices[i] ? `<div class="pr">${esc(prices[i])}</div>` : ''}</div>`).join('');
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="sc-win${M ? ' m' : ''}" id="sc-win" data-uc-hidden>
      ${M ? '' : `<div class="bar"><i></i><i></i><i></i><span class="tab">${esc(S.name)}</span></div>`}
      <div class="hdr">${logo(S.domain, 'lg')}<span class="sp"></span><span>${esc(B.search)}</span><span>${esc(B.cart)} <b id="sc-cart">2</b></span></div>
      <div class="grid" id="sc-grid">${cards}</div>
      <div class="pdp" id="sc-pdp" data-uc-hidden><div class="im"><img data-uc-product="1" alt=""><span class="sc-badge big" id="sc-pbd" data-uc-hidden>${esc(bl[1] || bl[0])}</span></div>
        <div class="info"><div class="nm" data-uc-pname="1"></div>${prices[1] ? `<div class="pr">${esc(prices[1])}</div>` : ''}
          <div class="why" id="sc-why" data-uc-hidden><b>${esc(bl[1] || bl[0])}</b><span>${esc(why[1] || why[0])}</span><small>✓ ${esc(B.verified)}</small></div>
          <button id="sc-add">${esc(B.add)}</button></div></div>
      <div class="tip" id="sc-tip" data-uc-hidden><b>${esc(bl[0])}</b>${esc(why[0])}</div></div>`));
    const T = UC.timeline({ duration: 20, cursorStart: M ? null : [1100, 600] });
    let t = 0.6;
    T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-win', t, { anim: 'pop', dur: 0.45 });
    t += 1.0;
    for (let i = 0; i < eligible; i++) T.show('#sc-bd' + i, t + i * 0.55, { anim: 'pop', dur: 0.35 });
    t += eligible * 0.55 + 0.8;
    T.move(M ? [110, 330] : [330, 330], t, 0.7).show('#sc-tip', t + 0.1, { anim: 'up', dur: 0.3 });
    t += 2.2; T.hide('#sc-tip', t, { dur: 0.2 }); T.tap('#sc-c1 .im', t + 0.6, { travel: 0.6, press: false });
    t += 0.9; T.hide('#sc-grid', t, { anim: 'fade', dur: 0.25 }).show('#sc-pdp', t + 0.2, { anim: 'fade', dur: 0.35 });
    t += 0.8; T.show('#sc-pbd', t, { anim: 'pop', dur: 0.35 });
    t += 0.5; T.show('#sc-why', t, { anim: 'up', dur: 0.35 });
    t += 2.0; T.tap('#sc-add', t, { travel: 0.7 }).text('#sc-add', esc(B.added), t + 0.15).cls('#sc-add', 'ok', t + 0.15).text('#sc-cart', '3', t + 0.2);
    T.duration = t + 1.8; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------------- Fit reassurance in the cart (Web Templates) ----------------
  const FTXT = {
    tr: { cartTitle: 'Sepetin', size: 'Beden', qty: 'Adet', remove: 'Kaldır', checkout: 'Siparişi Tamamla', title: 'İki beden arasında mısın?',
      text: 'Sepetinde aynı ürünün birden fazla bedeni var. Sipariş vermeden önce beden rehberimize göz at.', cta: 'Beden Rehberini Gör',
      guide: 'Beden Rehberi', chartHead: ['Beden', 'Göğüs (cm)', 'Bel (cm)'], best: (s) => `Sana en uygun beden: ${s}`, search: 'Ara', cart: 'Sepet', done: '✓ Siparişe geçiliyor' },
    en: { cartTitle: 'Your Cart', size: 'Size', qty: 'Quantity', remove: 'Remove', checkout: 'Checkout', title: 'Between two sizes?',
      text: 'You have more than one size of the same item in your cart. Check our size guide before you order.', cta: 'View Size Guide',
      guide: 'Size Guide', chartHead: ['Size', 'Chest (cm)', 'Waist (cm)'], best: (s) => `Your best fit: ${s}`, search: 'Search', cart: 'Cart', done: '✓ Going to checkout' },
  };
  function fit(cfg) {
    const S = setup(cfg), F = S.L === TXT.tr ? FTXT.tr : FTXT.en, M = S.mobile;
    const val = (k, ...a) => { const v = cfg[k]; if (v != null && v !== '') return v; const d = F[k]; return typeof d === 'function' ? d(...a) : d; };
    const sizes = (Array.isArray(cfg.sizes) && cfg.sizes.length >= 2 ? cfg.sizes : ['M', 'L']).slice(0, 2);
    const best = cfg.fit || sizes[0];
    const price = Array.isArray(cfg.prices) && cfg.prices[0] ? cfg.prices[0] : (cfg.price || '');
    const chart = Array.isArray(cfg.chart) && cfg.chart.length ? cfg.chart.map((r) => String(r).split(/\s*[,;]\s*/))
      : [['S', '88–92', '72–76'], ['M', '96–100', '80–84'], ['L', '104–108', '88–92'], ['XL', '112–116', '96–100']];
    const row = (i) => `<div class="sc-crow" id="sc-row${i}"><div class="im"><img data-uc-product="0" alt=""></div><div class="info">
      <div class="nm" data-uc-pname="0">${esc(cfg.productName || '')}</div><div class="meta">${price ? `<span>${esc(price)}</span>` : ''}<span>${esc(val('size'))} ${esc(sizes[i])}</span></div>
      <div class="meta"><span>${esc(val('qty'))}</span><span class="q">1</span></div><a class="rm" id="sc-rm${i}">${esc(val('remove'))}</a></div></div>`;
    const head = (Array.isArray(cfg.chartHead) && cfg.chartHead.length ? cfg.chartHead : val('chartHead'));
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="sc-win sc-fit${M ? ' m' : ''}" id="sc-win" data-uc-hidden>
      ${M ? '' : `<div class="bar"><i></i><i></i><i></i><span class="tab">${esc(S.name)}</span></div>`}
      <div class="hdr">${logo(S.domain, 'lg')}<span class="sp"></span><span>${esc(val('search'))}</span><span>${esc(val('cart'))} <b id="sc-cart">2</b></span></div>
      <div class="cart"><div class="ct">${esc(val('cartTitle'))}</div>${row(0)}${row(1)}<button class="co" id="sc-co">${esc(val('checkout'))}</button></div>
      <div class="msg" id="sc-msg" data-uc-hidden><span class="x">✕</span><b>📏 ${esc(val('title'))}</b><p>${bold(val('text'))}</p><button id="sc-cta">${esc(val('cta'))}</button></div>
      <div class="guide" id="sc-guide" data-uc-hidden><div class="gh"><b>${esc(val('guide'))}</b><span class="x">✕</span></div>
        <table><tr>${head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr>${chart.map((r) => `<tr class="${String(r[0]).trim() === String(best).trim() ? 'best' : ''}" ${String(r[0]).trim() === String(best).trim() ? 'id="sc-best"' : ''}>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>
        <div class="fitc" id="sc-fitc" data-uc-hidden>✓ ${esc(val('best', best))}</div></div></div>`));
    const T = UC.timeline({ duration: 20, cursorStart: M ? null : [1100, 640] });
    let t = 0.6;
    T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-win', t, { anim: 'pop', dur: 0.45 });
    T.move(M ? [160, 300] : [420, 330], t + 1.4, 0.8).move(M ? [160, 470] : [420, 470], t + 2.4, 0.7);
    t += 3.0; T.show('#sc-msg', t, { anim: M ? 'up' : 'left', dur: 0.45 });
    t += 2.2; T.tap('#sc-cta', t, { travel: 0.7 });
    t += 0.3; T.show('#sc-guide', t, { anim: M ? 'sheet' : 'slideR', dur: 0.45 });
    t += 1.2; T.cls('#sc-best', 'on', t); T.show('#sc-fitc', t + 0.3, { anim: 'pop', dur: 0.3 });
    t += 2.0; T.tap('#sc-guide .x', t, { travel: 0.6 }); T.hide('#sc-guide', t + 0.15, { anim: M ? 'fade' : 'slideR', dur: 0.35 }).hide('#sc-msg', t + 0.15, { anim: 'fade', dur: 0.3 });
    const drop = String(sizes[0]).trim() === String(best).trim() ? 1 : 0;
    t += 0.9; T.tap('#sc-rm' + drop, t, { travel: 0.7 });
    t += 0.2; T.hide('#sc-row' + drop, t, { anim: 'fade', dur: 0.3 }).text('#sc-cart', '1', t + 0.1);
    t += 1.0; T.tap('#sc-co', t, { travel: 0.7 }).text('#sc-co', esc(val('done')), t + 0.15).cls('#sc-co', 'ok', t + 0.15);
    T.duration = t + 1.8; window.__UC_DURATION = T.duration;
    return T;
  }

  // ---------- Advent calendar (Web Templates): 24 doors, today's door opens, gift edit + optional coupon + tomorrow's clue ----------
  const ATXT = {
    tr: { kicker: 'YILBAŞI TAKVİMİ', title: 'Her gün yeni bir sürpriz', sub: 'Her gece 00:00\'da yeni bir kapı açılır.', locked: 'Gece yarısı açılır',
      edit: 'Biraz ışıltı', text: 'Bugünün seçkisi: ışıltıyı sevenler için takılar.', cta: 'Seçkiyi keşfet', clue: 'Yarının ipucu: kış sabahları için sıcak bir dokunuş ☕',
      codeLabel: 'Bugünün kodu', copied: '✓ Kopyalandı', today: 'BUGÜN', shopping: '✓ Seçki açılıyor' },
    en: { kicker: 'ADVENT CALENDAR', title: 'One door a day', sub: 'A new door opens every night at midnight.', locked: 'Opens at midnight',
      edit: 'A little sparkle', text: 'Today\'s edit: jewelry for someone who loves a little sparkle.', cta: 'Shop the edit', clue: 'Tomorrow\'s clue: something cosy for slow winter mornings ☕',
      codeLabel: 'Today\'s code', copied: '✓ Copied', today: 'TODAY', shopping: '✓ Opening the edit' },
  };
  function advent(cfg) {
    if (!cfg.theme) cfg.theme = 'christmas'; document.documentElement.classList.add('uc-has-adv');
    const S = setup(cfg), A = S.L === TXT.tr ? ATXT.tr : ATXT.en, M = S.mobile;
    const val = (k) => (cfg[k] != null && cfg[k] !== '' ? cfg[k] : A[k]);
    const days = Math.max(6, Math.min(31, +cfg.days || 24)), day = Math.max(1, Math.min(days, +cfg.day || 14));
    const COLS = M ? 4 : 8, palette = ['linear-gradient(160deg,#a0182c,#6d0f1e)', 'linear-gradient(160deg,#1d5c3f,#103a28)', 'linear-gradient(160deg,#f6efdc,#e4d6b0)', 'linear-gradient(160deg,#7a1424,#4d0b16)', 'linear-gradient(160deg,#245f45,#153d2c)'];
    const doors = Array.from({ length: days }, (_, i) => {
      const d = i + 1, st = d < day ? 'past' : d === day ? 'today' : 'future';
      return `<div class="door ${st}" id="sc-door${d}" style="--dc:${palette[(d * 3 + (d >> 2)) % palette.length]}"><span class="n">${d}</span>${st === 'past' ? '<span class="ck">✓</span>' : st === 'future' ? '<span class="lk">🔒</span>' : `<span class="td">${esc(A.today)}</span>`}</div>`;
    }).join('');
    const imgs = [0, 1, 2].map((i) => `<img data-uc-product="${i}" alt="">`).join('');
    S.scr.append(h(`<div class="uc-dim" id="sc-dim" data-uc-hidden></div>`));
    S.scr.append(h(`<div class="sc-adv${M ? ' m' : ''}" id="sc-adv" data-uc-hidden>
      ${(() => { const n = M ? 12 : 26, c = ['#ff4d4d', '#ffd34d', '#4dd38a', '#6ec6ff', '#ff9a3c']; return `<svg class="lights" viewBox="0 0 1000 40" preserveAspectRatio="none"><path d="M0 4 Q 125 30 250 6 T 500 6 T 750 6 T 1000 4" fill="none" stroke="#0a1f15" stroke-width="2.5"/>${Array.from({ length: n }, (_, i) => { const x = (i + 0.5) * 1000 / n, y = 6 + 18 * Math.abs(Math.sin(Math.PI * x / 250)); return `<circle cx="${x}" cy="${y + 6}" r="13" fill="${c[i % 5]}" opacity=".28"/><ellipse cx="${x}" cy="${y + 6}" rx="5" ry="7" fill="${c[i % 5]}"/>`; }).join('')}</svg>`; })()}<span class="corner l">🎄</span><span class="corner r">🎁</span><div class="hd"><div class="k">${esc(val('kicker'))}</div><h2>${bold(val('title'))}</h2><p>${esc(val('sub'))}</p></div>
      <div class="grid" style="grid-template-columns:repeat(${COLS},1fr)">${doors}</div>
      <div class="tip" id="sc-tip" data-uc-hidden>🔒 ${esc(val('locked'))}</div>
      <div class="reveal" id="sc-rev" data-uc-hidden><div class="band"><div class="rk">★ ${esc(A.today)} · ${day} ★</div><svg class="gift" viewBox="0 0 100 100"><rect x="14" y="44" width="72" height="48" rx="5" fill="#b81d33"/><rect x="8" y="32" width="84" height="16" rx="4" fill="#d22a42"/><rect x="45" y="32" width="10" height="60" fill="#f3dc94"/><path d="M50 32 C 36 10, 18 18, 30 30 Z" fill="#f3dc94" stroke="#b8913a" stroke-width="2"/><path d="M50 32 C 64 10, 82 18, 70 30 Z" fill="#f3dc94" stroke="#b8913a" stroke-width="2"/><circle cx="50" cy="31" r="5" fill="#b8913a"/><g fill="#f3dc94"><path d="M12 14l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M88 10l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z"/></g></svg></div><div class="body"><h3>${bold(val('edit'))}</h3><p>${bold(val('text'))}</p>
        <div class="imgs">${imgs}</div>
        ${S.noOffer ? '' : `<div class="code"><small>${esc(A.codeLabel)}</small><b>${esc(S.coupon)}</b><button id="sc-copy">${esc(S.L === TXT.tr ? 'Kopyala' : 'Copy')}</button></div>`}
        <button class="cta" id="sc-cta">${esc(val('cta'))}</button>
        <div class="clue">✨ ${bold(val('clue'))}</div></div></div></div>`));
    const T = UC.timeline({ duration: 24, cursorStart: M ? null : [1150, 650] });
    let t = 0.8;
    T.show('#sc-dim', t, { anim: 'fade', dur: 0.3 }).show('#sc-adv', t, { anim: 'pop', dur: 0.5 });
    const next = day < days ? day + 1 : null;
    t += 1.6;
    if (next) { T.tap('#sc-door' + next, t, { travel: 0.9, press: false }); T.show('#sc-tip', t + 0.1, { anim: 'pop', dur: 0.25 }); T.cls('#sc-door' + next, 'shake', t + 0.05, { until: t + 0.6 }); t += 1.6; T.hide('#sc-tip', t, { dur: 0.2 }); }
    t += 0.3; T.tap('#sc-door' + day, t, { travel: 0.8 });
    T.cls('#sc-door' + day, 'open', t + 0.1);
    t += 0.7; T.show('#sc-rev', t, { anim: 'pop', dur: 0.45 });
    t += 2.4;
    if (!S.noOffer) { T.tap('#sc-copy', t, { travel: 0.7 }).text('#sc-copy', esc(A.copied), t + 0.15).cls('#sc-copy', 'ok', t + 0.15); t += 1.4; }
    T.tap('#sc-cta', t, { travel: 0.6 }).text('#sc-cta', esc(cfg.done || A.shopping), t + 0.15).cls('#sc-cta', 'ok', t + 0.15);
    T.duration = t + 2.0; window.__UC_DURATION = T.duration;
    return T;
  }

  const SCENES = { whatsapp, popup, wheel, push, agent, journey, architect, recommender, clicker, badges, fit, advent };
  // forgiving type names (agents sometimes use the product or template name instead of the scene type)
  const ALIASES = { clickergame: 'clicker', 'clicker-game': 'clicker', game: 'clicker', tap: 'clicker', tapgame: 'clicker', scratch: 'wheel', spin: 'wheel', spintowin: 'wheel',
    gamification: 'wheel', webtemplates: 'popup', 'web-templates': 'popup', webtemplate: 'popup', onsite: 'popup', exitintent: 'popup', lead: 'popup', newsletter: 'popup',
    webpush: 'push', apppush: 'push', notification: 'push', agentone: 'agent', chat: 'agent', assistant: 'agent', smartrecommender: 'recommender',
    recommendation: 'recommender', recommendations: 'recommender', badge: 'badges', productbadges: 'badges', calendar: 'advent', adventcalendar: 'advent', countdown: 'advent', sizeguide: 'fit', size: 'fit', fitcheck: 'fit', cart: 'fit', cartmessage: 'fit', socialproof: 'badges', datamatch: 'badges', fbt: 'recommender', search: 'recommender', story: 'journey', personalization: 'journey', flow: 'architect' };
  window.UC.scene = function (cfg) {
    cfg = cfg || {};
    let key = String(cfg.type || '').toLowerCase().replace(/[\s_]+/g, '');
    if (!SCENES[key] && ALIASES[key]) { if (key === 'search' && !cfg.widget) cfg.widget = 'search'; key = ALIASES[key]; }
    const f = SCENES[key];
    if (!f) throw new Error('UC.scene: unknown type "' + cfg.type + '" (use whatsapp, popup, wheel, clicker, badges, fit, advent, push, agent, recommender, journey or architect)');
    cfg.type = key;
    return f(cfg);
  };
})();
