// Quick Shift: карта змін і підказки адрес (Leaflet + CARTO + Photon/OSM). Без ключів API.
const LVIV = [49.8397, 24.0297];
const BBOX = '23.85,49.74,24.2,49.93';
const GEO_KEY = 'qs_geo_v1';
const DISTRICT_XY = { 'Галицький': [49.8415, 24.0315], 'Франківський': [49.8245, 24.0230], 'Личаківський': [49.8330, 24.0650], 'Шевченківський': [49.8590, 24.0150], 'Сихівський': [49.7840, 24.0600], 'Залізничний': [49.8350, 23.9800] };
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/';
const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readGeo = () => { try { return JSON.parse(localStorage.getItem(GEO_KEY) || '{}'); } catch { return {}; } };
const writeGeo = (o) => { try { localStorage.setItem(GEO_KEY, JSON.stringify(o)); } catch {} };

/* ---------- геокодування (Photon: OpenStreetMap, без ключа) ---------- */
function labelOf(p) {
  const street = p.street || (p.housenumber ? '' : p.name) || '';
  const line = [street, p.housenumber].filter(Boolean).join(', ');
  return { value: line || p.name || '', title: p.name && p.name !== street ? p.name : '', sub: [p.district || p.suburb, p.city].filter(Boolean).join(', ') };
}
export async function searchAddress(q, signal) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(/львів|lviv/i.test(q) ? q : q + ' Львів')}&limit=7&lat=${LVIV[0]}&lon=${LVIV[1]}&bbox=${BBOX}&lang=default`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('geo');
  const j = await r.json();
  return (j.features || []).filter((f) => f.geometry?.coordinates).map((f) => {
    const l = labelOf(f.properties || {});
    return { ...l, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], type: f.properties?.type || '' };
  }).filter((x) => x.value).filter((x, i, a) => a.findIndex((y) => y.value === x.value && y.title === x.title) === i).slice(0, 6);
}

/* ---------- автозаповнення адреси у формах ---------- */
export function attachAddress(input) {
  if (!input || input.dataset.ac) return;
  input.dataset.ac = '1';
  input.setAttribute('autocomplete', 'off');
  const form = input.form;
  const wrap = input.closest('label') || input.parentElement;
  wrap.classList.add('ac-wrap');
  const list = document.createElement('div');
  list.className = 'ac-list'; list.hidden = true; list.setAttribute('role', 'listbox');
  const hint = document.createElement('div');
  hint.className = 'ac-hint muted small';
  const field = (n) => { let el = form?.querySelector(`input[name="${n}"]`); if (!el && form) { el = document.createElement('input'); el.type = 'hidden'; el.name = n; form.appendChild(el); } return el; };
  const setHint = (ok) => { hint.className = 'ac-hint small ' + (ok ? 'ok' : 'muted'); hint.textContent = ok ? 'Адресу знайдено. Зміна з’явиться на карті в цьому місці.' : 'Почніть вводити вулицю й оберіть варіант зі списку, щоб зміна була на карті.'; };
  wrap.appendChild(list); wrap.appendChild(hint);
  const has = form && field('lat')?.value;
  setHint(!!has);
  let items = [], idx = -1, timer, ctrl;
  const close = () => { list.hidden = true; idx = -1; };
  const draw = () => {
    list.innerHTML = items.map((x, i) => `<button type="button" role="option" class="ac-it${i === idx ? ' on' : ''}" data-i="${i}">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>
      <span><b>${esc(x.title ? x.title + ', ' + x.value : x.value)}</b><small>${esc(x.sub)}</small></span></button>`).join('');
    list.hidden = !items.length;
  };
  const pick = (x) => {
    input.value = x.value;
    if (form) { field('lat').value = x.lat.toFixed(6); field('lng').value = x.lng.toFixed(6); }
    setHint(true); close();
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  input.addEventListener('input', () => {
    if (form) { const a = field('lat'), b = field('lng'); a.value = ''; b.value = ''; }
    setHint(false);
    clearTimeout(timer); ctrl?.abort();
    const q = input.value.trim();
    if (q.length < 3) { items = []; draw(); return; }
    timer = setTimeout(async () => {
      ctrl = new AbortController();
      try { items = await searchAddress(q, ctrl.signal); idx = -1; draw(); } catch (e) { if (e.name !== 'AbortError') { items = []; draw(); } }
    }, 280);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); idx = (idx + 1) % items.length; draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); idx = (idx - 1 + items.length) % items.length; draw(); }
    else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); pick(items[idx]); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => { const b = e.target.closest('.ac-it'); if (b) { e.preventDefault(); pick(items[+b.dataset.i]); } });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

/* ---------- Leaflet ---------- */
let leafletP;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletP) return leafletP;
  leafletP = new Promise((res, rej) => {
    const fail = () => { leafletP = null; rej(new Error('Не вдалося завантажити карту. Перевірте з’єднання.')); };
    // Стилі й скрипт чекаємо разом: без CSS Leaflet плитки на мить стають величезними і мобільна сторінка «стрибає» у десктопну.
    let css = false, js = false;
    const done = () => { if (css && js) res(window.L); };
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = LEAFLET + 'leaflet.min.css';
    link.onload = () => { css = true; done(); }; link.onerror = fail; document.head.appendChild(link);
    const sc = document.createElement('script'); sc.src = LEAFLET + 'leaflet.min.js';
    sc.onload = () => { js = true; done(); }; sc.onerror = fail; document.head.appendChild(sc);
  });
  return leafletP;
}

const km = (a, b) => {
  const R = 6371, rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const fmtKm = (d) => d < 1 ? `${Math.round(d * 10) * 100} м` : `${d.toFixed(d < 10 ? 1 : 0)} км`;
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

let teardown = null;

/**
 * ctx: { sb, uid, shifts, applied(Map), esc, num, tf, hoursOf, dayLabel, mapsLink, needDocs, prefs, matchPrefs }
 */
export async function renderMap(ctx, show, my, isCurrent) {
  teardown?.();
  const L = await loadLeaflet();
  if (!isCurrent(my)) return;
  const { shifts, applied, num, tf, hoursOf, dayLabel, mapsLink, needDocs } = ctx;
  const geo = readGeo();
  const total = (s) => Math.round(s.hourly_rate * hoursOf(s));
  const venueOf = (s) => s.venues || {};
  const coordOf = (v) => (v.lat != null && v.lng != null) ? { ll: [v.lat, v.lng], approx: false }
    : geo[v.address] ? { ll: geo[v.address], approx: false }
    : DISTRICT_XY[v.district] ? { ll: DISTRICT_XY[v.district], approx: true } : null;

  const roles = [...new Set(shifts.map((s) => s.role))];
  const st = { day: 'all', role: 'all', mine: false, near: null, sel: null, hover: null };
  const hasPrefs = ctx.mode === 'worker' && (ctx.prefs.roles.length || ctx.prefs.districts.length);
  const seen = (() => { try { return localStorage.getItem('qs_map_intro') === '1'; } catch { return true; } })();

  show(`<section class="mp${ctx.embed ? ' embed' : ''}" id="mp">
    <div class="mp-top">
      <div class="mp-title">${ctx.embed ? '' : '<h1>Карта змін</h1>'}
        ${ctx.demo ? '<p class="muted mp-demo-row"><span class="mp-demo">Візуалізація*</span><span id="mp-count" hidden>0</span><span id="mp-count-l" hidden></span><span>Умовні мітки: так працюватиме карта</span></p>' : `<p class="muted"><span class="live-dot"></span><span id="mp-count">0</span> <span id="mp-count-l">змін</span> у закладах Львова. Кожна мітка це заклад, який шукає людину.</p>`}</div>
      <div class="mp-chips" id="mp-chips"></div>
    </div>
    ${seen || ctx.embed ? '' : `<div class="mp-intro" id="mp-intro"><div><b>Як користуватись картою</b><p>Мітка з ціною це зміна в закладі. Натисніть на неї, щоб побачити час, оплату й відгукнутись. Кнопка «Біля мене» покаже найближчі.</p></div><button type="button" class="mp-x" id="mp-intro-x" aria-label="Закрити">×</button></div>`}
    <div class="mp-grid">
      <div class="mp-mapwrap"><div id="mp-map" class="mp-map" aria-label="Карта змін у Львові"></div>
        <div class="mp-ctl"><button type="button" class="mp-fab" id="mp-near" aria-label="Біля мене"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg><span>Біля мене</span></button>
        <button type="button" class="mp-fab sq" id="mp-fit" aria-label="Показати всі"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>
        <div class="mp-card" id="mp-card" hidden></div>
        <div class="mp-load" id="mp-load" hidden><span class="live-dot"></span>Шукаю адреси на карті…</div></div>
      <aside class="mp-side" id="mp-side" aria-label="Список змін"></aside>
    </div></section>`);

  const el = (id) => document.getElementById(id);
  const mapEl = el('mp-map');
  if (!mapEl) return;
  const map = L.map(mapEl, { zoomControl: false, attributionControl: true, center: LVIV, zoom: 13, minZoom: 11, maxZoom: 18, zoomSnap: .25, zoomDelta: .5, wheelPxPerZoomLevel: 90, preferCanvas: true });
  map.attributionControl.setPrefix(false);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  const dark = () => document.documentElement.dataset.theme === 'dark';
  // Плитки OpenStreetMap без ключа. Темна тема робиться фільтром, світла м'яко тонується під наш персик.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const tint = () => { mapEl.dataset.theme = dark() ? 'dark' : 'light'; };
  tint();
  const mo = new MutationObserver(tint); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const layer = L.layerGroup().addTo(map);
  let userMark = null;

  const visible = () => shifts.filter((s) => {
    if (st.role !== 'all' && s.role !== st.role) return false;
    const now = new Date(); const t = new Date(s.starts_at);
    if (st.day === 'today' && !sameDay(t, now)) return false;
    if (st.day === 'tomorrow' && !sameDay(t, new Date(now.getTime() + 864e5))) return false;
    if (st.day === 'week' && t - now > 7 * 864e5) return false;
    if (st.mine && !ctx.matchPrefs(s, ctx.prefs)) return false;
    return true;
  });
  const dist = (s) => { const c = coordOf(venueOf(s)); return st.near && c ? km(st.near, c.ll) : null; };

  const drawChips = () => {
    const chip = (k, v, t, on) => `<button type="button" class="fchip${on ? ' on' : ''}" data-k="${k}" data-v="${v}">${t}</button>`;
    el('mp-chips').innerHTML = [['all', 'Усі'], ['today', 'Сьогодні'], ['tomorrow', 'Завтра'], ['week', '7 днів']].map(([v, t]) => chip('day', v, t, st.day === v)).join('')
      + (hasPrefs ? chip('mine', st.mine ? '0' : '1', '★ Для мене', st.mine) : '')
      + '<span class="mp-sep"></span>' + [['all', 'Усі ролі'], ...roles.map((r) => [r, esc(r)])].map(([v, t]) => chip('role', v, t, st.role === v)).join('');
  };

  const shiftCard = (s, o = {}) => {
    const v = venueOf(s), d = dist(s), a = applied.get(s.id);
    return `<article class="mp-it${st.sel === s.id ? ' on' : ''}" data-id="${s.id}" data-venue="${esc(v.id || '')}" tabindex="0">
      <div class="mp-it-top"><div><span class="day-tag${sameDay(s.starts_at, new Date()) ? ' hot' : ''}">${esc(dayLabel(s.starts_at))}</span><h3>${esc(s.role)}</h3></div>
        <div class="mp-price"><b>${esc(num(total(s)))} ₴</b><small>${esc(num(s.hourly_rate))} ₴/год</small></div></div>
      <div class="mp-time">${esc(tf.format(new Date(s.starts_at)))} – ${esc(tf.format(new Date(s.ends_at)))}</div>
      <div class="muted small">${esc([v.name, v.district && v.district + ' р-н', v.address].filter(Boolean).join(' · '))}</div>
      ${d != null ? `<div class="mp-dist">${fmtKm(d)} від вас</div>` : ''}
      ${o.full ? `${s.notes ? `<p class="muted small">${esc(s.notes)}</p>` : ''}<p class="muted small">Що потрібно: ${esc(needDocs(s.role))}.</p>` : ''}
      ${ctx.demo ? `<div class="mp-act"><span class="pill">приклад*</span><span class="pill">місць: ${s.slots}</span></div></article>` : ''}
      ${ctx.demo ? '' : `<div class="mp-act">${ctx.mode === 'guest' ? `<a class="btn sm" href="#/signup?role=worker">Відгукнутись</a>` : ctx.mode === 'view' ? '' : a ? `<span class="pill ok">Ви відгукнулись</span>` : `<button class="btn sm" data-action="apply" data-id="${s.id}">Відгукнутись</button>`}
        <a class="btn ghost sm" href="${mapsLink(v)}" target="_blank" rel="noopener">Маршрут</a><span class="pill">місць: ${s.slots}</span></div></article>`}`;
  };

  const drawList = () => {
    let list = visible();
    if (st.near) list = list.slice().sort((a, b) => (dist(a) ?? 1e9) - (dist(b) ?? 1e9));
    el('mp-count').textContent = list.length;
    el('mp-count-l').textContent = list.length % 10 === 1 && list.length % 100 !== 11 ? 'зміна' : 'змін';
    el('mp-side').innerHTML = list.length ? list.map((s) => shiftCard(s)).join('')
      : `<div class="empty">${shifts.length ? 'За цими фільтрами змін немає. Змініть день або роль.' : 'Відкритих змін поки немає. Заходьте пізніше.'}</div>`;
    return list;
  };

  /* кластеризація за пікселями */
  const icon = (html, cls) => L.divIcon({ className: 'pin-wrap ' + (cls || ''), html, iconSize: [0, 0] });
  let firstPaint = true;
  const paint = () => {
    layer.clearLayers();
    const list = visible();
    const byV = new Map();
    list.forEach((s) => { const v = venueOf(s); const c = coordOf(v); if (!c) return; const k = v.id || v.address; if (!byV.has(k)) byV.set(k, { c, v, shifts: [] }); byV.get(k).shifts.push(s); });
    const pts = [...byV.values()].map((g) => ({ ...g, p: map.latLngToLayerPoint(g.c.ll) }));
    const groups = [];
    pts.forEach((p) => {
      const near = groups.find((g) => Math.hypot(g.p.x - p.p.x, g.p.y - p.p.y) < 54);
      if (near) { near.items.push(p); near.p = L.point((near.p.x * (near.items.length - 1) + p.p.x) / near.items.length, (near.p.y * (near.items.length - 1) + p.p.y) / near.items.length); }
      else groups.push({ p: p.p, items: [p] });
    });
    let n = 0;
    groups.forEach((g) => {
      const delay = firstPaint && !reduce() ? `style="animation-delay:${Math.min(n++ * 55, 900)}ms"` : '';
      if (g.items.length > 1) {
        const cnt = g.items.reduce((a, i) => a + i.shifts.length, 0);
        const ll = map.layerPointToLatLng(g.p);
        const m = L.marker(ll, { icon: icon(`<div class="pin cl" ${delay}><b>${cnt}</b></div>`), keyboard: true, riseOnHover: true }).addTo(layer);
        m.on('click', () => map.flyToBounds(L.latLngBounds(g.items.map((i) => i.c.ll)), { padding: [90, 90], maxZoom: 17, duration: reduce() ? 0 : .7 }));
      } else {
        const it = g.items[0], hot = it.shifts.some((s) => sameDay(s.starts_at, new Date()));
        const best = Math.max(...it.shifts.map(total)), sel = it.shifts.some((s) => s.id === st.sel) || it.shifts.some((s) => s.id === st.hover);
        const html = `<div class="pin${hot ? ' hot' : ''}${sel ? ' sel' : ''}${it.c.approx ? ' approx' : ''}" ${delay}><span class="pin-i"></span><b>${it.shifts.length > 1 ? 'до ' : ''}${esc(num(best))} ₴</b>${it.shifts.length > 1 ? `<i class="pin-n">${it.shifts.length}</i>` : ''}</div>`;
        const m = L.marker(it.c.ll, { icon: icon(html, sel ? 'top' : ''), keyboard: true, zIndexOffset: sel ? 900 : 0, riseOnHover: true }).addTo(layer);
        m.on('click', () => select(it.shifts[0].id, true));
      }
    });
    firstPaint = false;
  };

  const fit = (animate = true) => {
    const pts = visible().map((s) => coordOf(venueOf(s))?.ll).filter(Boolean);
    if (st.near) pts.push(st.near);
    if (!pts.length) { map.setView(LVIV, 13); return; }
    if (pts.length === 1) { map.setView(pts[0], 15, { animate }); return; }
    map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 16, animate: animate && !reduce() });
  };

  const showCard = (s) => {
    const c = el('mp-card');
    if (!s) { c.hidden = true; c.innerHTML = ''; return; }
    c.innerHTML = `<button type="button" class="mp-x" data-close="1" aria-label="Закрити">×</button>${shiftCard(s, { full: true })}`;
    c.hidden = false; c.classList.remove('in'); void c.offsetWidth; c.classList.add('in');
  };
  function select(id, fromMap) {
    st.sel = id;
    const s = shifts.find((x) => x.id === id);
    showCard(s);
    const c = s && coordOf(venueOf(s));
    if (c) map.flyTo(c.ll, Math.max(map.getZoom(), 15), { duration: reduce() ? 0 : .7 });
    paint(); drawList();
    const it = el('mp-side')?.querySelector(`[data-id="${id}"]`);
    if (it && fromMap) it.scrollIntoView({ block: 'nearest', behavior: reduce() ? 'auto' : 'smooth' });
  }

  const refresh = () => { drawChips(); drawList(); paint(); };
  refresh();
  setTimeout(() => { map.invalidateSize(); fit(false); paint(); }, 60);
  map.on('zoomend', paint);

  /* події */
  const root = el('mp');
  root.addEventListener('click', (e) => {
    const ch = e.target.closest('[data-k]');
    if (ch) { const k = ch.dataset.k, v = ch.dataset.v; if (k === 'mine') st.mine = v === '1'; else st[k] = v; st.sel = null; showCard(null); refresh(); fit(); return; }
    if (e.target.closest('[data-close]')) { st.sel = null; showCard(null); refresh(); return; }
    if (e.target.closest('[data-action],a')) return;
    const it = e.target.closest('.mp-it');
    if (it && it.closest('#mp-side')) select(it.dataset.id, false);
  });
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const it = e.target.closest('.mp-it'); if (it && it.closest('#mp-side')) select(it.dataset.id, false); } });
  root.addEventListener('mouseover', (e) => { const it = e.target.closest('#mp-side .mp-it'); const id = it?.dataset.id || null; if (id !== st.hover) { st.hover = id; paint(); } });
  root.addEventListener('mouseleave', () => { if (st.hover) { st.hover = null; paint(); } });
  el('mp-fit').addEventListener('click', () => fit());
  el('mp-intro-x')?.addEventListener('click', () => { try { localStorage.setItem('qs_map_intro', '1'); } catch {} el('mp-intro').remove(); map.invalidateSize(); });
  el('mp-near').addEventListener('click', () => {
    if (st.near) { st.near = null; userMark?.remove(); userMark = null; el('mp-near').classList.remove('on'); refresh(); fit(); return; }
    if (!navigator.geolocation) return ctx.toast('Ваш браузер не дає визначити місце', true);
    el('mp-near').classList.add('busy');
    navigator.geolocation.getCurrentPosition((pos) => {
      el('mp-near').classList.remove('busy'); el('mp-near').classList.add('on');
      st.near = [pos.coords.latitude, pos.coords.longitude];
      userMark?.remove();
      userMark = L.marker(st.near, { icon: icon('<div class="me"><i></i></div>'), interactive: false, zIndexOffset: 1000 }).addTo(map);
      refresh();
      const nearest = drawList()[0];
      const c = nearest && coordOf(venueOf(nearest));
      map.fitBounds(L.latLngBounds([st.near, ...(c ? [c.ll] : [])]), { padding: [90, 90], maxZoom: 16, animate: !reduce() });
    }, () => { el('mp-near').classList.remove('busy'); ctx.toast('Не вдалося визначити місце. Дозвольте доступ до геопозиції.', true); }, { enableHighAccuracy: true, timeout: 9000 });
  });

  /* пошук координат для закладів, у яких їх ще немає */
  let stop = false;
  const pending = [...new Map(shifts.map((s) => [venueOf(s).id || venueOf(s).address, venueOf(s)])).values()].filter((v) => v.address && v.lat == null && !geo[v.address] && !(v.address in geo));
  (async () => {
    if (!pending.length) return;
    el('mp-load').hidden = false;
    for (const v of pending) {
      if (stop) return;
      try {
        const r = await searchAddress(v.address);
        geo[v.address] = r[0] ? [r[0].lat, r[0].lng] : null;
        writeGeo(geo);
        if (r[0] && ctx.uid && v.owner_id === ctx.uid) ctx.sb.from('venues').update({ lat: r[0].lat, lng: r[0].lng }).eq('id', v.id).then(() => {});
        if (!stop) paint();
      } catch { /* мережа: спробуємо наступного разу */ }
      await new Promise((r) => setTimeout(r, 380));
    }
    if (!stop) { const l = el('mp-load'); if (l) l.hidden = true; fit(false); }
  })();

  teardown = () => { stop = true; mo.disconnect(); map.remove(); teardown = null; };
}

export const leaveMap = () => teardown?.();
