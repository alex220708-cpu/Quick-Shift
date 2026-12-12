import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { renderMap, attachAddress, leaveMap } from './map.js?v=7';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js?v=2';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $tabs = document.getElementById('tabs');
const $toast = document.getElementById('toast');

const SHIFT_ROLES = ['Бариста', 'Офіціант', 'Бармен', 'Кухар', 'Помічник кухаря', 'Адміністратор', 'Хостес', 'Посудомийник'];
const VENUE_TYPES = ['Ресторан', 'Кав’ярня або кафе', 'Бар або паб', 'Фастфуд, пекарня', 'Готель або банкетний зал', 'Кейтеринг чи івент', 'Інше'];
const DISTRICTS = ['Галицький', 'Франківський', 'Личаківський', 'Шевченківський', 'Сихівський', 'Залізничний'];
const APP_STATUS = { pending: 'Очікує відповіді', rejected: 'Заклад обрав іншого', withdrawn: 'Скасовано', accepted: 'Прийнято', completed: 'Зміну завершено', no_show: 'Не вийшов' };
const SHIFT_STATUS = { open: 'Відкрита', filled: 'Закрита', in_progress: 'Триває', completed: 'Завершена', cancelled: 'Скасована' };
const UNLOCK_PRICE = 80;

let session = null;
let profile = null;
let seq = 0;
let prevHash = null;
let tgWaiting = false;
let tgPoll;
let unread = 0;

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => new Intl.NumberFormat('uk-UA').format(n);
const KYIV = 'Europe/Kyiv';
const dtf = new Intl.DateTimeFormat('uk-UA', { timeZone: KYIV, weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const tf = new Intl.DateTimeFormat('uk-UA', { timeZone: KYIV, hour: '2-digit', minute: '2-digit' });
const when = (a, b) => `${dtf.format(new Date(a))} – ${tf.format(new Date(b))}`;
const isPast = (iso) => new Date(iso) < new Date();
const ymd = (d) => d.toLocaleDateString('sv-SE', { timeZone: KYIV });
const kyivMonth = (d) => ymd(new Date(d)).slice(0, 7);
/* дата й час, введені за київським часом, у момент UTC (незалежно від поясу браузера) */
function kyivToDate(dateStr, timeStr) {
  const [y, mo, d] = dateStr.split('-').map(Number), [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: KYIV, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t;
  };
  return new Date(guess - offset(guess - offset(guess)));
}
const options = (list, sel) => list.map((x) => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
const pill = (text, kind = '') => `<span class="pill ${kind}">${esc(text)}</span>`;
const money = (n) => `${num(Math.round(Number(n) * 100) / 100)} грн`;
const DOC_KINDS = { sanitary: 'Санітарна книжка', id: 'Паспорт або ID-картка', other: 'Інший документ' };
const AI_BADGE = { ok: ['ШІ: підходить', 'ok'], name_mismatch: ['ШІ: ім’я не збігається', 'warn'], mismatch: ['ШІ: не той документ', 'bad'], unreadable: ['ШІ: не читається', 'bad'], unchecked: ['Не перевірено ШІ', 'warn'] };
const DOC_STATUS = { pending: ['На перевірці', 'warn'], verified: ['Перевірено', 'ok'], rejected: ['Відхилено', 'bad'] };
const PAY_METHODS = { card: 'картку', apple: 'Apple Pay', google: 'Google Pay', mono: 'monopay' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let payTimer;
function openPaySheet(html) {
  let el = document.getElementById('pay-sheet');
  if (!el) { el = document.createElement('div'); el.id = 'pay-sheet'; el.className = 'sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); document.body.appendChild(el); requestAnimationFrame(() => el.classList.add('on')); }
  el.innerHTML = `<div class="sheet-card">${html}</div>`;
}
function closePaySheet() { const el = document.getElementById('pay-sheet'); if (!el) return; el.id = 'pay-sheet-old'; el.classList.remove('on'); setTimeout(() => el.remove(), 250); }
const luhn = (d) => { let sum = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return sum % 10 === 0; };
// З номера картки ми зберігаємо лише останні 4 цифри. Повний номер, термін дії та CVV нікуди не надсилаються.
const last4 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d) ? d.slice(-4) : null; };
const DIIA_READY = false;
const diiaBtn = (label) => !DIIA_READY ? '' :  `<button type="button" class="diia" data-action="diia">${label} <img src="assets/diia.png" alt="Дія"></button>`;
const sumHtml = (id, x) => `<div class="ai-sum" data-sum="${esc(id)}"><b>${x.ai ? '✦ AI-підсумок відгуків' : 'Відгуки'} · ${x.review_count}</b><span>${esc(x.summary)}</span></div>`;

function human(err) {
  const m = String(err?.message || err || '');
  const map = [
    ['all slots are filled', 'Усі місця на цю зміну вже зайняті.'],
    ['applications_', 'Ви вже відгукувались на цю зміну.'],
    ['duplicate key', 'Такий запис уже існує.'],
    ['row-level security', 'Ця дія вам недоступна.'],
    ['Invalid login credentials', 'Неправильна пошта або пароль.'],
    ['User already registered', 'Ця пошта вже зареєстрована. Спробуйте увійти.'],
    ['Email not confirmed', 'Підтвердіть пошту за посиланням у листі.'],
    ['Password should be at least', 'Пароль занадто короткий.'],
    ['workers can only withdraw', 'Виконавець може лише скасувати свій відгук.'],
    ['invalid status change', 'Так змінити статус не можна.'],
    ['only venues can open contacts', 'Відкривати контакти можуть лише заклади.'],
    ['create a venue first', 'Спершу додайте свій заклад.'],
    ['worker not found', 'Виконавця не знайдено.'],
    ['Bucket not found', 'Сховище документів недоступне.'],
    ['mime type', 'Дозволені файли: PDF, JPG або PNG.'],
    ['refund window expired', 'Заявку на повернення можна подати протягом 72 годин після оплати.'],
    ['refund already requested', 'Заявку на цей платіж уже подано.'],
    ['unlock not found', 'Платіж не знайдено.'],
    ['invalid card', 'Перевірте дані картки.'],
    ['Failed to fetch', 'Немає зв’язку з сервером. Перевірте інтернет і спробуйте ще раз.'],
    ['NetworkError', 'Немає зв’язку з сервером. Перевірте інтернет і спробуйте ще раз.'],
    ['rate limit', 'Занадто багато спроб. Зачекайте хвилину й повторіть.'],
    ['has_finance', 'У цього є платежі, тому видалити не можна: фінансові записи зберігаємо для обліку. Заблокуйте акаунт замість видалення.'],
    ['cannot delete yourself', 'З власним акаунтом так робити не можна.'],
    ['User is banned', 'Акаунт заблоковано. Напишіть на quickshift.lviv@gmail.com.'],
    ['shift not found', 'Зміну не знайдено.'],
    ['review not found', 'Відгук не знайдено.'],
    ['bad status', 'Некоректний статус.'],
    ['bad audience', 'Оберіть, кому надсилати.'],
    ['bad text', 'Текст має бути від 3 до 500 символів.'],
    ['bad link', 'Некоректне посилання.'],
    ['admin account', 'Акаунт адміністратора змінювати не можна.'],
    ['bad name', 'Вкажіть ім’я (до 120 символів).'],
    ['bad venue name', 'Вкажіть назву закладу (до 120 символів).'],
    ['bad phone', 'Телефон занадто довгий.'],
    ['account not found', 'Акаунт не знайдено.'],
    ['forbidden', 'Ця дія доступна лише адміністратору.'],
  ];
  const hit = map.find(([k]) => m.includes(k));
  if (hit) return hit[1];
  return /[А-Яа-яІіЇїЄє]/.test(m) ? m : 'Сталася помилка. Спробуйте ще раз.';
}

let toastTimer;
function toast(msg, bad = false) {
  $toast.textContent = msg;
  $toast.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.className = 'toast'), 4200);
}

const mobileNoVT = matchMedia('(max-width: 900px), (pointer: coarse)'); // телефони: без view transition, iOS на мить "віддаляє" сторінку
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let loadTimer = 0;
let showTok = 0;   // кожен новий показ скасовує ще не застосовані попередні (інакше запізніла анімація затирає нову сторінку)
// Показати HTML одразу, без анімації. Скасовує відкладені покази.
const showNow = (html) => { clearTimeout(loadTimer); showTok++; $app.innerHTML = html; };
// Показати HTML з анімацією переходу. Promise виконується, коли HTML уже в DOM (або показ скасовано).
const show = (html) => {
  clearTimeout(loadTimer);
  const tok = ++showTok;
  let applied = false;
  const swap = () => { if (applied || tok !== showTok) return; applied = true; $app.innerHTML = html; };
  const root = document.documentElement;
  if (!document.startViewTransition || mobileNoVT.matches || calmMotion.matches || !$app.firstElementChild || document.hidden || root.classList.contains('theme-vt')) { swap(); return Promise.resolve(); }
  root.classList.add('route-vt');
  let vt;
  try { vt = document.startViewTransition(swap); } catch { swap(); root.classList.remove('route-vt'); return Promise.resolve(); }
  vt.ready.catch(() => {});   // перерваний перехід (нова сторінка раніше, ніж закінчилась анімація) не помилка
  vt.finished.catch(() => {}).finally(() => root.classList.remove('route-vt'));
  // updateCallbackDone виконується навіть якщо анімацію перервано; на випадок збою підстрахуємось.
  return vt.updateCallbackDone.catch(() => {}).then(swap);
};
const loading = () => { clearTimeout(loadTimer); loadTimer = setTimeout(() => { $app.innerHTML = '<div class="skel-wrap" aria-busy="true" aria-label="Завантаження"><div class="skel h"></div><div class="skel"></div><div class="skel"></div></div>'; }, 220); };
const message = (title, text, href = '#/', label = 'На головну') => show(`<section class="narrow"><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p><a class="btn ghost" href="${esc(href)}">${esc(label)}</a></section>`);

/* ---------- navigation ---------- */
const initial = (s) => (String(s || '').trim()[0] || '•').toUpperCase();
let pendingScroll = null;
function renderNav() {
  const cur = location.hash.split('?')[0] || '#/';
  const curFull = location.hash || '#/';
  const a = (h, t, on, extra = '') => `<a href="${h}" class="${on ? 'on ' : ''}${extra}">${t}</a>`;
  let html;
  if (session && profile) {
    const venue = profile.role === 'venue';
    const admin = profile.role === 'admin';
    const links = admin
      ? [['#/admin', 'Огляд', []], ['#/admin?t=users', 'Акаунти', []], ['#/admin?t=shifts', 'Зміни', []], ['#/admin?t=pay', 'Платежі', []]]
      : venue
      ? [['#/venue', 'Мої зміни', ['#/venue']], ['#/workers', 'Виконавці', ['#/workers', '#/unlock', '#/contact']], ['#/payments', 'Мої оплати', ['#/payments']]]
      : [['#/shifts', 'Відкриті зміни', ['#/shifts']], ['#/map', 'Карта', ['#/map']], ['#/calendar', 'Календар', ['#/calendar']], ['#/my', 'Мої відгуки', ['#/my']], ['#/profile', 'Профіль', ['#/profile', '#/views']]];
    const bell = `Сповіщення${unread ? `<span class="badge">${unread > 9 ? '9+' : unread}</span>` : ''}`;
    const first = String(profile.full_name || '').split(' ')[0] || (admin ? 'Адмін' : venue ? 'Заклад' : 'Профіль');
    const aT = new URLSearchParams(location.hash.split('?')[1] || '').get('t') || 'overview';
    const aG = { overview: '#/admin', users: '#/admin?t=users', shifts: '#/admin?t=shifts', pay: '#/admin?t=pay', refunds: '#/admin?t=pay' };
    const isOn = (h, set) => admin ? (cur === '#/admin' || cur === '#/') && aG[aT] === h : set.includes(cur);
    const ICO = { '#/venue': 'M4 7h16M4 12h16M4 17h10', '#/workers': 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 19c0-3 3-5 6-5s6 2 6 5M17 8a2.5 2.5 0 010 5M18 14c2 .5 3 2 3 4', '#/payments': 'M3 7h18v11H3zM3 11h18M7 15h3', '#/shifts': 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.5 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z', '#/my': 'M5 5h14v10H9l-4 4z', '#/calendar': 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', '#/map': 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14', '#/profile': 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c0-4 4-6 8-6s8 2 8 6', '#/admin': 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', '#/admin?t=shifts': 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', '#/admin?t=pay': 'M3 7h18v11H3zM3 11h18M7 15h3', '#/admin?t=refunds': 'M4 12a8 8 0 108-8M4 4v5h5', '#/admin?t=users': 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 19c0-3 3-5 6-5s6 2 6 5M17 8a2.5 2.5 0 010 5M18 14c2 .5 3 2 3 4', '#/admin?t=docs': 'M7 3h7l4 4v14H7zM14 3v4h4', '#/admin?t=stats': 'M5 20V10M12 20V4M19 20v-7', '#/notify': 'M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4' };
    const tab = (h, t, on, badge = '') => `<a href="${h}" class="${on ? 'on' : ''}"${on ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICO[h]}"/></svg><span>${t}</span>${badge}</a>`;
    const nb = unread ? `<b class="badge">${unread > 9 ? '9+' : unread}</b>` : '';
    if ($tabs) $tabs.innerHTML = links.filter(([h]) => h !== '#/my').map(([h, t, set]) => tab(h, t.replace('Відкриті зміни', 'Зміни').replace('Мої відгуки', 'Відгуки').replace('Мої оплати', 'Оплати'), isOn(h, set))).join('') + tab('#/notify', 'Події', cur === '#/notify', nb);
    document.body.classList.add('has-tabs');
    html = links.map(([h, t, set]) => a(h, t, isOn(h, set), 'nav-main')).join('') + a('#/notify', bell, cur === '#/notify', 'nav-main') +
      `<a class="user-chip" href="${admin ? '#/admin' : venue ? '#/venue' : '#/profile'}" aria-label="${esc(first)}"><i>${esc(initial(first))}</i><span>${esc(first)}</span></a><button class="out" data-action="logout">Вийти</button>`;
  } else {
    if ($tabs) $tabs.innerHTML = '';
    document.body.classList.remove('has-tabs');
    html = a('#/how', 'Як це працює', cur === '#/how', 'nav-hide') +
      `<a href="#/" class="nav-hide" data-action="go" data-to="venue">Закладам</a><a href="#/" class="nav-hide" data-action="go" data-to="worker">Виконавцям</a>` +
      a('#/login', 'Увійти', cur === '#/login') + `<a class="btn sm brand join" href="#/signup">Реєстрація</a>`;
  }
  $nav.innerHTML = html;
}

async function refreshUnread() {
  const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
  unread = count || 0;
}

async function loadProfile() {
  const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error) throw error;
  profile = data;
  if (data && data.role !== 'admin') {
    const { data: bl } = await sb.from('account_blocks').select('reason').eq('user_id', session.user.id).maybeSingle();
    if (bl) { profile = null; toast('Акаунт заблоковано' + (bl.reason ? ': ' + bl.reason : '') + '. Напишіть на quickshift.lviv@gmail.com.', true); await sb.auth.signOut(); throw new Error('blocked'); }
  }
}

const BASE_TITLE = 'Quick Shift: підробіток у кав’ярнях і ресторанах Львова. Зміни для HoReCa';
const PAGE_TITLES = { about: 'Про нас і контакти | Quick Shift', how: 'Як це працює | Quick Shift', terms: 'Умови користування | Quick Shift', refund: 'Повернення коштів | Quick Shift', privacy: 'Політика конфіденційності | Quick Shift', login: 'Вхід | Quick Shift', forgot: 'Відновлення пароля | Quick Shift', signup: 'Реєстрація | Quick Shift' };
function setSeo(path) {
  document.title = session ? 'Quick Shift' : PAGE_TITLES[path] || BASE_TITLE;
  const c = document.getElementById('canon');
  if (c && location.protocol.startsWith('http')) c.href = location.origin + '/';
  let r = document.querySelector('meta[name=robots]');
  if (r) r.content = session || path === 'login' || path === 'signup' || path === 'forgot' ? 'noindex, nofollow' : 'index, follow, max-image-preview:large';
}
let recovery = false;   // користувач прийшов за посиланням «відновити пароль»
async function route() {
  closePaySheet();
  clearInterval(supportTimer);
  if (!(location.hash || '').startsWith('#/map')) leaveMap();
  const my = ++seq;
  if (!(location.hash || '').startsWith('#/map')) document.body.dataset.page = '';   // на карту йдемо без проміжного стану, щоб сторінка не «стрибала»
  if (!(location.hash || '').startsWith('#/notify')) prevHash = location.hash || '#/';
  const rawHash = location.hash || '';
  const isAnchor = rawHash.length > 1 && !rawHash.startsWith('#/');   // #how, #venue: якорі лендингу, не маршрути
  if (isAnchor && !pendingScroll) pendingScroll = rawHash.slice(1);
  const [path, qs] = (isAnchor ? '' : rawHash.replace(/^#\/?/, '')).split('?');
  const params = new URLSearchParams(qs || '');
  setSeo(path);
  try {
    if (recovery) { renderNav(); return viewReset(); }
    if (path === 'forgot' && !session) { renderNav(); return viewForgot(); }
    if (path === 'privacy') { renderNav(); return viewPrivacy(); }
    if (path === 'terms') { renderNav(); return viewTerms(); }
    if (path === 'refund') { renderNav(); return viewRefund(); }
    if (path === 'about') { renderNav(); return viewAbout(); }
    if (path === 'home') {
      renderNav(); document.body.dataset.page = 'landing'; viewLanding();
      if (pendingScroll) { const id = pendingScroll; pendingScroll = null; setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 60); }
      return;
    }
    if (path === 'how') { renderNav(); document.body.dataset.page = 'landing'; return viewHow(); }
    if (path === 'map') { renderNav(); return await viewMap(my); }
    if (!session) {
      renderNav();
      if (path === 'login') return viewAuth('login', params);
      if (path === 'signup') return viewAuth('signup', params);
      document.body.dataset.page = 'landing';
      viewLanding();
      if (pendingScroll) { const id = pendingScroll; pendingScroll = null; setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 60); }
      return;
    }
    if (!profile) await loadProfile();
    if (my !== seq) return;
    if (path !== 'notify') await refreshUnread();
    if (my !== seq) return;
    renderNav();
    if (!profile) return message('Профіль не знайдено', 'Спробуйте вийти й зареєструватись знову.');
    loading();
    if (path === 'notify') return await viewNotify(my);
    if (path === 'support') return await viewSupport(my);
    if (profile.role === 'venue') {
      if (path === 'workers') return await viewWorkers(my);
      if (path === 'unlock') return await viewUnlock(my, params);
      if (path === 'paid') return await viewPaid(my, params);
      if (path === 'contact') return await viewContact(my, params);
      if (path === 'payments') return await viewPayments(my);
      return await viewVenue(my);
    }
    if (profile.role === 'worker') {
      if (path === 'calendar') return await viewCalendar(my);
      if (path === 'my') return await viewMy(my);
      if (path === 'profile') return await viewProfile(my);
      if (path === 'views') return await viewViews(my);
      return await viewFeed(my);
    }
    if (profile.role === 'admin') return await viewAdmin(my, params);
    return message('Невідома роль', 'Зверніться до підтримки.');
  } catch (err) {
    console.error('route', err);
    if (my !== seq) return;
    show(`<section class="narrow"><h1>Не вдалося завантажити</h1><p class="muted">${esc(human(err))}</p><button class="btn" data-action="reload">Спробувати ще раз</button></section>`);
  }
}

/* ---------- privacy policy ---------- */
const OPERATOR = { name: 'Голубовський Олексій Любомирович', address: 'м. Київ, 01013, вул. Верхогляда Андрія, 14-А', email: 'quickshift.lviv@gmail.com' };
const POLICY_DATE = '27 листопада 2026 р.';
function viewPrivacy() {
  const o = OPERATOR;
  show(`<section class="narrow legal"><h1 class="t-notify">Політика конфіденційності</h1>
    <p class="muted">Остання редакція: ${POLICY_DATE}</p>
    <div class="card legal-body">
    <h2>1. Хто обробляє ваші дані</h2>
    <p>Сайт Quick Shift (далі — «Платформа») належить ФОП ${esc(o.name)}, адреса: ${esc(o.address)}. Звернення щодо даних: <b>${esc(o.email)}</b>. Ми є володільцем ваших персональних даних і обробляємо їх відповідно до Закону України «Про захист персональних даних».</p>
    <h2>2. Які дані ми збираємо</h2>
    <ul>
      <li><b>Акаунт:</b> ім’я, пошта, телефон або Telegram, роль (заклад чи виконавець), пароль (зберігається лише у захищеному вигляді).</li>
      <li><b>Виконавець:</b> навички, досвід, рейтинг і відгуки, відмітки приходу та відходу зі змін.</li>
      <li><b>Заклад:</b> назва, тип, адреса, район, опубліковані зміни.</li>
      <li><b>Документи:</b> санітарна книжка та документ, що посвідчує особу, якщо ви їх завантажуєте або надаєте через «Дію». Файли доступні вам та закладам, які відкрили ваш контакт; до оплати заклад бачить лише назви документів.</li>
      <li><b>Платежі закладів:</b> сума (80 грн за відкритий контакт), дата, квитанція та останні 4 цифри картки. Повний номер картки ми не зберігаємо, його обробляє платіжний провайдер.</li>
      <li><b>Telegram:</b> ідентифікатор чату, якщо ви підключили сповіщення.</li>
      <li><b>Технічні дані:</b> дані сесії в браузері, потрібні для входу. Рекламних трекерів ми не використовуємо.</li>
    </ul>
    <h2>3. Навіщо ми це робимо</h2>
    <ul>
      <li>створити й підтримувати ваш акаунт;</li>
      <li>показувати зміни, приймати відгуки й підтверджувати, що виконавець — реальна, перевірена людина;</li>
      <li>приймати оплату за відкриття контакту виконавця;</li>
      <li>надсилати важливі сповіщення (на сайті та в Telegram);</li>
      <li>рахувати рейтинги та формувати короткий підсумок відгуків за допомогою ШІ;</li>
      <li>виконувати вимоги закону.</li>
    </ul>
    <p>Підстава: ваша згода, виконання договору з вами (умов користування Платформою) та вимоги законодавства.</p>
    <h2>4. Кому ми передаємо дані</h2>
    <ul>
      <li><b>Заклади:</b> до оплати заклад бачить лише ім’я (з першою літерою прізвища), рейтинг, навички, досвід, район і те, які документи додано. Телефон або Telegram і самі файли документів відкриваються закладу лише після того, як він оплатив відкриття контакту. Виконавець бачить, які заклади відкрили його контакт.</li>
      <li><b>Постачальники послуг:</b> хостинг і база даних (Supabase), Telegram (сповіщення), платіжний провайдер (оплата), служби «Дії» (вхід і документи, коли підключені), постачальник ШІ (Anthropic): для підсумків відгуків передаються лише тексти відгуків без контактних даних, а для автоматичної перевірки завантажених вами документів передається сам файл документа й ім’я з профілю, лише на час перевірки.</li>
      <li><b>Державні органи:</b> лише за законною вимогою.</li>
    </ul>
    <p>Ми не продаємо ваші дані і не передаємо їх у країни-агресори та підсанкційним особам.</p>
    <h2>5. Скільки ми зберігаємо дані</h2>
    <p>Доки діє ваш акаунт. Після видалення акаунта ми видаляємо або знеособлюємо дані, крім тих, які зобов’язані зберігати за законом (наприклад, платіжні записи для обліку). Завантажені документи ви можете видалити самі в профілі будь-коли.</p>
    <h2>6. Ваші права</h2>
    <p>Ви можете: дізнатися, які дані ми маємо; виправити їх; вимагати видалення; відкликати згоду; заперечити проти обробки; подати скаргу до Уповноваженого Верховної Ради України з прав людини. Напишіть на ${esc(o.email)} — ми відповімо протягом 30 днів.</p>
    <h2>7. Безпека</h2>
    <p>Дані передаються через захищене з’єднання (HTTPS), доступ до таблиць обмежений правилами доступу на рівні бази даних, документи зберігаються у закритому сховищі. У разі витоку даних ми повідомимо вас і відповідні органи.</p>
    <h2>8. Вік</h2>
    <p>Платформа призначена для осіб від 16 років.</p>
    <h2>9. Зміни</h2>
    <p>Ми можемо оновлювати політику. Нова редакція набирає чинності з моменту публікації на цій сторінці, дата зверху.</p>
    </div></section>`);
}



/* ---------- admin ---------- */
const RF_REASONS = { unreachable: 'Виконавець не відповідає', wrong_data: 'Дані в анкеті неправдиві', refused: 'Виконавець відмовився', duplicate: 'Подвійне списання або помилка', other: 'Інша причина' };
const ADMIN_TABS = [['overview', 'Огляд'], ['refunds', 'Повернення'], ['users', 'Акаунти'], ['shifts', 'Зміни'], ['pay', 'Платежі'], ['reviews', 'Відгуки'], ['docs', 'Документи'], ['support', 'Підтримка'], ['broadcast', 'Розсилка'], ['log', 'Журнал']];
const LOG_LABELS = {
  account_edit: 'Акаунт відредаговано', account_delete: 'Акаунт видалено', block: 'Акаунт заблоковано', unblock: 'Акаунт розблоковано',
  doc_verified: 'Документ підтверджено', doc_rejected: 'Документ відхилено', doc_pending: 'Документ повернено на перевірку',
  shift_open: 'Зміну відкрито', shift_filled: 'Набір на зміну закрито', shift_completed: 'Зміну завершено', shift_cancelled: 'Зміну скасовано', shift_delete: 'Зміну видалено',
  review_delete: 'Відгук видалено', broadcast: 'Розсилка', refund_approved: 'Повернення схвалено', refund_rejected: 'Повернення відхилено',
};
const ADMIN_LINKS = [['', 'Без посилання'], ['#/shifts', 'Відкриті зміни (для виконавців)'], ['#/workers', 'Виконавці (для закладів)'], ['#/venue', 'Мої зміни (для закладів)'], ['#/profile', 'Профіль (для виконавців)']];

let adminOv = null, adminUsers = [], adminShifts = [], adminPay = { unlocks: [], stuck: [] }, adminReviews = [], adminLog = [];
const adq = { users: '', shifts: '', pay: '', reviews: '', log: '' };   // пошукові рядки
const adf = { users: '', shifts: '' };                                   // фільтри-«чіпи»
const dFmt = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', year: 'numeric' });
const dtFmt = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fd1 = (iso) => (iso ? dFmt.format(new Date(iso)) : '—');
const fd2 = (iso) => (iso ? dtFmt.format(new Date(iso)) : '—');
const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

function downloadCsv(name, rows) {
  const cell = (c) => { let s = String(c ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

const adBar = (kind, ph, chips = [], extra = '') => `<div class="au-bar"><input type="search" data-aq="${kind}" placeholder="${esc(ph)}" value="${esc(adq[kind] || '')}" autocomplete="off" aria-label="${esc(ph)}">
  ${chips.length ? `<div class="actions fchips">${chips.map(([v, t]) => `<button class="fchip ${(adf[kind] || '') === v ? 'on' : ''}" data-action="adfilter" data-k="${kind}" data-v="${v}">${t}</button>`).join('')}</div>` : ''}${extra}</div>
  <p class="muted small">Показано: <b id="ad-count">0</b> з <span id="ad-total">0</span></p><div id="ad-list" class="list"></div>`;
const adHas = (kind, fields) => { const q = (adq[kind] || '').trim().toLowerCase(); return !q || fields.some((x) => String(x ?? '').toLowerCase().includes(q)); };
function adFill(items, total, card, empty = 'Нічого не знайдено.') {
  const el = document.getElementById('ad-list'); if (!el) return;
  document.getElementById('ad-count').textContent = items.length;
  document.getElementById('ad-total').textContent = total;
  el.innerHTML = items.map(card).join('') || `<div class="empty">${empty}</div>`;
}
const ADRAW = { users: () => drawAccounts(), shifts: () => drawShifts(), pay: () => drawPay(), reviews: () => drawReviews(), log: () => drawLog() };

async function viewAdmin(my, params) {
  const t = params.get('t');
  const tab = ADMIN_TABS.some(([k]) => k === t) ? t : 'overview';
  const { data: ov, error: oe } = await sb.rpc('admin_overview');
  if (oe) throw oe;
  adminOv = ov;
  const badge = (k) => (k === 'refunds' ? ov.refund_pending : k === 'docs' ? ov.docs_pending : 0);
  const tabs = `<div class="chips admin-tabs" role="tablist">${ADMIN_TABS.map(([k, n]) => `<a class="fchip${tab === k ? ' on' : ''}" href="#/admin${k === 'overview' ? '' : '?t=' + k}">${n}${badge(k) ? `<b class="badge">${badge(k)}</b>` : ''}</a>`).join('')}</div>`;
  let body = '';
  if (tab === 'overview') {
    body = adminOverviewHtml(ov);
  } else if (tab === 'refunds') {
    const { data: rs, error } = await sb.from('refund_requests').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    const ids = (rs || []).map((r) => r.unlock_id);
    const us = ids.length ? (await sb.from('contact_unlocks').select('id, venue_id, worker_id, receipt, method, last4, amount, created_at').in('id', ids)).data || [] : [];
    const vids = [...new Set(us.map((u) => u.venue_id))], wids = [...new Set(us.map((u) => u.worker_id))];
    const vs = vids.length ? (await sb.from('venues').select('id, name, owner_id').in('id', vids)).data || [] : [];
    const ps = wids.length ? (await sb.from('profiles').select('id, full_name, phone').in('id', wids)).data || [] : [];
    const U = Object.fromEntries(us.map((u) => [u.id, u])), V = Object.fromEntries(vs.map((v) => [v.id, v])), P = Object.fromEntries(ps.map((p) => [p.id, p]));
    const card = (r) => {
      const u = U[r.unlock_id] || {}, v = V[u.venue_id] || {}, p = P[u.worker_id] || {};
      const open = r.status === 'pending';
      return `<div class="card"><div class="shift-head"><div><h3>${esc(v.name || 'Заклад')} → ${esc(p.full_name || 'Виконавець')}</h3>
        <div class="muted small">${esc(dtf.format(new Date(r.created_at)))} · квитанція ${esc(u.receipt || '—')} · ${esc(PAY_METHODS[u.method] === 'картку' ? 'картка' : (PAY_METHODS[u.method] || u.method || ''))}${u.last4 ? ' •••• ' + esc(u.last4) : ''} · ${money(u.amount || UNLOCK_PRICE)}</div>
        <div class="muted small">Контакт виконавця: ${esc(p.phone || '—')}</div></div>${pill(open ? 'Очікує' : r.status === 'approved' ? 'Схвалено' : 'Відхилено', open ? 'warn' : r.status === 'approved' ? 'ok' : '')}</div>
        <p><b>${esc(RF_REASONS[r.reason] || r.reason)}</b>${r.comment ? '. ' + esc(r.comment) : ''}</p>
        ${open ? `<div class="line"><input class="rn" placeholder="Коментар для закладу (необов’язково)" maxlength="300" style="flex:1;min-width:200px"><div class="actions"><button class="btn sm" data-action="refundDecide" data-id="${esc(r.id)}" data-st="approved">Схвалити</button><button class="btn ghost sm" data-action="refundDecide" data-id="${esc(r.id)}" data-st="rejected">Відхилити</button></div></div>
        <p class="muted small">Після «Схвалити» поверніть 80 ₴ закладу у кабінеті банку або еквайра: сайт кошти самостійно не повертає.</p>` : r.admin_note ? `<p class="muted small">Коментар: ${esc(r.admin_note)}</p>` : ''}</div>`;
    };
    const pend = (rs || []).filter((r) => r.status === 'pending'), done = (rs || []).filter((r) => r.status !== 'pending');
    body = `<h2>Очікують рішення (${pend.length})</h2><div class="list">${pend.map(card).join('') || '<div class="empty">Нових заявок немає.</div>'}</div>
      ${done.length ? `<h2>Оброблені</h2><div class="list">${done.map(card).join('')}</div>` : ''}`;
  } else if (tab === 'users') {
    const { data, error } = await sb.rpc('admin_list_accounts');
    if (error) throw error;
    adminUsers = data || [];
    body = adBar('users', 'Пошук: ім’я, заклад, телефон, пошта', [['', 'Усі'], ['worker', 'Виконавці'], ['venue', 'Заклади'], ['unverified', 'Неперевірені'], ['blocked', 'Заблоковані'], ['finance', 'З платежами']],
      `<div class="actions"><button class="btn ghost sm" data-action="exportUsers">Експорт CSV</button></div>`);
  } else if (tab === 'shifts') {
    const { data, error } = await sb.rpc('admin_list_shifts');
    if (error) throw error;
    adminShifts = data || [];
    body = adBar('shifts', 'Пошук: заклад, посада', [['', 'Усі'], ['open', 'Відкриті'], ['soon', 'Найближчі 48 год'], ['nobody', 'Без відгуків'], ['completed', 'Завершені'], ['cancelled', 'Скасовані']]);
  } else if (tab === 'pay') {
    const { data, error } = await sb.rpc('admin_list_payments');
    if (error) throw error;
    adminPay = data || { unlocks: [], stuck: [] };
    const sum = adminPay.unlocks.reduce((a, u) => a + Number(u.amount || 0), 0);
    const ref = adminPay.unlocks.filter((u) => u.refund_status === 'approved').reduce((a, u) => a + Number(u.amount || 0), 0);
    body = `<div class="stats"><div class="card"><div class="muted small">Оплат у списку</div><div class="big">${adminPay.unlocks.length}</div></div>
      <div class="card"><div class="muted small">Сума</div><div class="big">${money(sum)}</div></div>
      <div class="card"><div class="muted small">Повернено</div><div class="big">${money(ref)}</div></div>
      <div class="card"><div class="muted small">Чистий дохід</div><div class="big">${money(sum - ref)}</div></div></div>
      <div style="height:14px"></div>${adBar('pay', 'Пошук: заклад, виконавець, квитанція', [], `<div class="actions"><button class="btn ghost sm" data-action="exportPay">Експорт CSV для обліку</button></div>`)}
      ${adminPay.stuck.length ? `<h2>Незавершені чи збійні оплати</h2><div class="list">${adminPay.stuck.map((x) => `<div class="card"><div class="shift-head"><div><h3>${esc(x.owner_name || 'Заклад')} · ${money(x.amount)}</h3><div class="muted small">${esc(fd2(x.created_at))}${x.note ? ' · ' + esc(x.note) : ''}</div></div>${pill(x.status, 'warn')}</div></div>`).join('')}</div>` : ''}`;
  } else if (tab === 'reviews') {
    const { data, error } = await sb.rpc('admin_list_reviews');
    if (error) throw error;
    adminReviews = data || [];
    body = adBar('reviews', 'Пошук: автор, виконавець, текст');
  } else if (tab === 'docs') {
    const { data: ds, error } = await sb.from('documents').select('*').order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    const rank = { pending: 0, rejected: 1, verified: 2 };
    (ds || []).sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3));
    const oids = [...new Set((ds || []).map((d) => d.owner_id))];
    const ps = oids.length ? (await sb.from('profiles').select('id, full_name').in('id', oids)).data || [] : [];
    const P = Object.fromEntries(ps.map((p) => [p.id, p.full_name]));
    const st = { pending: ['Очікує', 'warn'], verified: ['Перевірено', 'ok'], rejected: ['Відхилено', ''] };
    body = `<h2>Документи виконавців</h2><div class="list">${(ds || []).map((d) => `<div class="card"><div class="shift-head"><div><h3>${esc(DOC_KINDS[d.kind] || d.kind)}</h3>
      <div class="muted small">${esc(P[d.owner_id] || 'Виконавець')} · ${esc(d.file_name)}${d.source === 'diia' ? ' · з Дії' : ''} · ${esc(dtf.format(new Date(d.created_at)))}</div>${d.ai_note ? `<div class="small" style="margin-top:4px">${esc(d.ai_note)}</div>` : ''}</div><div class="actions">${d.source === 'diia' ? '' : pill(...(AI_BADGE[d.ai_verdict || 'unchecked'] || ['', '']))}${pill(...(st[d.status] || [d.status, '']))}</div></div>
      <div class="actions">${d.file_path ? `<button class="btn ghost sm" data-action="opendoc" data-path="${esc(d.file_path)}">Переглянути файл</button>` : ''}
      <button class="btn sm" data-action="docDecide" data-id="${esc(d.id)}" data-st="verified">Підтвердити</button>
      <button class="btn ghost sm" data-action="docDecide" data-id="${esc(d.id)}" data-st="rejected">Відхилити</button></div></div>`).join('') || '<div class="empty">Документів ще немає.</div>'}</div>`;
  } else if (tab === 'support') {
    const uid2 = params.get('u');
    if (uid2) {
      const [{ data: msgs, error: me }, { data: pr }] = await Promise.all([sb.from('support_messages').select('*').eq('user_id', uid2).order('created_at'), sb.from('profiles').select('full_name, phone, role').eq('id', uid2).maybeSingle()]);
      if (me) throw me;
      body = `<p><a href="#/admin?t=support">← Усі розмови</a></p><h2>${esc(pr?.full_name || 'Користувач')}</h2><p class="muted small">${esc([pr?.role === 'venue' ? 'Заклад' : pr?.role === 'worker' ? 'Виконавець' : pr?.role, pr?.phone].filter(Boolean).join(' · '))}</p>
        <div class="sup-box"><div class="sup-list" id="sup-list" data-admin="1">${supportBubbles(msgs || [], true)}</div>
        <form class="sup-form" data-form="adminSupport"><input type="hidden" name="user_id" value="${esc(uid2)}"><textarea name="body" rows="2" maxlength="2000" placeholder="Відповідь користувачу" required></textarea><button class="btn" type="submit">Надіслати</button></form></div>`;
    } else {
      const { data: th, error: te } = await sb.rpc('admin_support_threads');
      if (te) throw te;
      body = `<h2>Чат підтримки</h2><div class="list">${(th || []).map((x) => `<a class="card sup-th" href="#/admin?t=support&u=${esc(x.user_id)}"><div class="shift-head"><div><h3>${esc(x.name)}</h3><div class="muted small">${esc(x.role === 'venue' ? 'Заклад' : x.role === 'worker' ? 'Виконавець' : x.role || '')} · ${esc(dtf.format(new Date(x.last_at)))}</div><p class="muted small">${x.last_from_admin ? 'Ви: ' : ''}${esc(String(x.last_body).slice(0, 140))}</p></div>${x.last_from_admin ? pill('Відповіли', 'ok') : pill('Чекає відповіді', 'warn')}</div></a>`).join('') || '<div class="empty">Повідомлень від користувачів поки немає.</div>'}</div>`;
    }
  } else if (tab === 'broadcast') {
    body = `<h2>Розсилка сповіщень</h2><p class="muted">Повідомлення з’явиться у розділі «Події» на сайті, а у кого підключено Telegram, прийде й туди. Заблокованим акаунтам розсилка не йде. Надіслане повернути не можна.</p>
      <form class="form card" data-form="adminBroadcast">
        <label>Кому<select name="audience"><option value="worker">Усім виконавцям (${adminOv.workers})</option><option value="venue">Усім закладам (${adminOv.venues})</option><option value="all">Усім (${adminOv.workers + adminOv.venues})</option></select></label>
        <label>Текст<textarea name="text" id="bc-text" rows="4" maxlength="500" required placeholder="Наприклад: У Львові зʼявились нові зміни на вихідні. Зайдіть і відгукніться."></textarea><span class="muted small"><span id="bc-n">0</span> / 500</span></label>
        <label>Посилання після натискання<select name="link">${ADMIN_LINKS.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select></label>
        <div class="actions"><button class="btn" type="submit">Надіслати</button></div>
      </form>`;
  } else {
    const { data, error } = await sb.from('admin_log').select('*').order('created_at', { ascending: false }).limit(300);
    if (error) throw error;
    adminLog = data || [];
    body = `<p class="muted">Усі дії адміністратора: редагування, блокування, видалення, рішення за документами, повернення, розсилки.</p>${adBar('log', 'Пошук у журналі')}`;
  }
  if (my !== seq) return;
  show(`<div class="page-head"><h1>Адмін-панель</h1></div>${tabs}${body}`);
  if (ADRAW[tab]) ADRAW[tab]();
}

function adminOverviewHtml(o) {
  const box = (t, v, s = '') => `<div class="card"><div class="muted small">${t}</div><div class="big">${v}</div>${s ? `<div class="muted small">${s}</div>` : ''}</div>`;
  const todo = [
    [o.refund_pending, 'заявок на повернення чекають рішення', '#/admin?t=refunds'],
    [o.docs_pending, 'документів на перевірці', '#/admin?t=docs'],
    [o.unfilled48, 'змін найближчих 48 годин без жодного відгуку', '#/admin?t=shifts'],
    [o.unverified, 'виконавців без підтвердженого ID', '#/admin?t=users'],
  ].filter((x) => x[0] > 0);
  const spark = (key, title) => {
    const s = o.series || [], max = Math.max(1, ...s.map((x) => x[key]));
    return `<div class="card"><div class="muted small">${title}: <b>${s.reduce((a, x) => a + x[key], 0)}</b> за 14 днів</div>
      <div class="spark">${s.map((x) => `<i style="height:${Math.round((x[key] / max) * 100)}%" title="${esc(x.d)}: ${x[key]}"></i>`).join('')}</div>
      <div class="spark-x"><span>${esc(s[0]?.d || '')}</span><span>${esc(s[s.length - 1]?.d || '')}</span></div></div>`;
  };
  return `<h2>Потребує уваги</h2>
    <div class="list">${todo.length ? todo.map(([n, t, h]) => `<a class="card todo" href="${h}"><b>${n}</b><span>${t}</span><i aria-hidden="true">→</i></a>`).join('') : '<div class="empty">Усе гаразд: нічого не чекає на вас.</div>'}</div>
    <h2>Цифри</h2>
    <div class="stats">
      ${box('Виконавців', o.workers, `нових за 7 днів: ${o.new7 > 0 ? o.new7 : 0}`)}
      ${box('Закладів', o.venues)}
      ${box('Відкритих змін', o.shifts_open, `створено за 7 днів: ${o.shifts_7} · усього: ${o.shifts_all}`)}
      ${box('Відкрито контактів', o.unlocks_all, `за 7 днів: ${o.unlocks_7} · за 30 днів: ${o.unlocks_30}`)}
      ${box('Дохід за 7 днів', money(o.rev_7), `за 30 днів: ${money(o.rev_30)}`)}
      ${box('Дохід усього', money(o.rev_all), `повернено: ${money(o.refunded)} · чистий: ${money(o.rev_all - o.refunded)}`)}
      ${box('Заблоковано', o.blocked)}
    </div>
    <h2>Останні 14 днів</h2>
    <div class="stats">${spark('reg', 'Реєстрації')}${spark('unlocks', 'Відкриті контакти')}${spark('shifts', 'Нові зміни')}</div>`;
}

/* --- акаунти --- */
function accountCard(u) {
  const venue = u.role === 'venue';
  const title = venue ? (u.venue_name || u.full_name || 'Заклад') : (u.full_name || 'Виконавець');
  const sub = venue && u.full_name ? `Контактна особа: ${u.full_name}` : '';
  const stats = venue ? `змін: ${u.n_shifts}` : `відгуків: ${u.n_apps} · документів: ${u.n_docs}`;
  const pills = [pill(venue ? 'Заклад' : 'Виконавець'),
    u.blocked ? pill('Заблоковано', 'bad') : '',
    !venue && u.verified ? pill('Перевірений', 'ok') : '',
    !venue && u.show_profile === false ? pill('Анкету приховано', 'warn') : '',
    u.has_note ? pill('Є нотатка') : '',
    u.has_finance ? pill('Є платежі', 'warn') : ''].join('');
  const sel = (name, list, cur, blank) => `<select name="${name}">${blank ? `<option value="">Не вказано</option>` : ''}${options(cur && !list.includes(cur) ? [...list, cur] : list, cur)}</select>`;
  const fields = venue
    ? `<label>Назва закладу<input name="venue_name" value="${esc(u.venue_name || '')}" maxlength="120" required></label>
       <label>Контактна особа<input name="full_name" value="${esc(u.full_name || '')}" maxlength="120" required></label>
       <label>Тип${sel('venue_type', VENUE_TYPES, u.venue_type, true)}</label>
       <label>Район${sel('venue_district', DISTRICTS, u.venue_district, true)}</label>
       <label>Адреса<input name="venue_address" value="${esc(u.venue_address || '')}" maxlength="200"></label>`
    : `<label>Ім’я<input name="full_name" value="${esc(u.full_name || '')}" maxlength="120" required></label>
       <label>Район${sel('worker_district', DISTRICTS, u.worker_district, true)}</label>
       <label class="au-chk"><input type="checkbox" name="verified" ${u.verified ? 'checked' : ''}> Перевірений виконавець</label>
       <label class="au-chk"><input type="checkbox" name="show_profile" ${u.show_profile !== false ? 'checked' : ''}> Анкету видно закладам</label>`;
  return `<div class="card au-card" data-uid="${esc(u.id)}"><div class="shift-head"><div><h3>${esc(title)}</h3>
      <div class="muted small">${esc(sub)}${sub ? ' · ' : ''}${esc(u.phone || 'без телефону')} · ${esc(u.email || 'без пошти')}</div>
      <div class="muted small">Реєстрація: ${esc(fd1(u.created_at))}${u.last_sign_in_at ? ' · вхід: ' + esc(fd1(u.last_sign_in_at)) : ''} · ${esc(stats)}</div></div>
      <div class="actions">${pills}</div></div>
    <div class="actions"><button class="btn ghost sm" data-action="audetail" data-id="${esc(u.id)}">Докладніше</button><button class="btn ghost sm" data-action="auedit" data-id="${esc(u.id)}">Редагувати</button>
      <button class="btn ghost sm" data-action="aublock" data-id="${esc(u.id)}">${u.blocked ? 'Розблокувати' : 'Заблокувати'}</button><button class="btn danger sm" data-action="audel" data-id="${esc(u.id)}">Видалити</button></div>
    <form class="form au-form" data-form="adminUser" hidden><input type="hidden" name="id" value="${esc(u.id)}"><input type="hidden" name="role" value="${esc(u.role)}">
      ${fields}<label>Телефон<input name="phone" type="tel" value="${esc(u.phone || '')}" maxlength="30"></label>
      <div class="actions"><button class="btn sm" type="submit">Зберегти</button><button class="btn ghost sm" type="button" data-action="auedit" data-id="${esc(u.id)}">Скасувати</button></div></form>
    <div class="au-detail" hidden></div></div>`;
}
function drawAccounts() {
  const f = adf.users;
  const list = adminUsers.filter((u) => {
    if (f === 'worker' || f === 'venue') { if (u.role !== f) return false; }
    else if (f === 'unverified') { if (u.role !== 'worker' || u.verified) return false; }
    else if (f === 'blocked') { if (!u.blocked) return false; }
    else if (f === 'finance') { if (!u.has_finance) return false; }
    return adHas('users', [u.full_name, u.venue_name, u.phone, u.email]);
  });
  adFill(list, adminUsers.length, accountCard);
}
function accountDetail(d) {
  const p = d.profile, venue = p.role === 'venue';
  const ul = (arr, f, empty) => (arr.length ? `<ul class="ad-ul">${arr.map(f).join('')}</ul>` : `<p class="muted small">${empty}</p>`);
  const blockInfo = d.block ? `<div class="ad-warn"><b>Заблоковано ${esc(fd1(d.block.blocked_at))}</b>${d.block.reason ? ': ' + esc(d.block.reason) : ''}</div>` : '';
  const rv = (r) => `<li>${esc(stars(r.rating))} · ${r.received ? 'від' : 'для'} ${esc(r.other_name || '—')} · ${esc(fd1(r.created_at))}${r.comment ? `<br><span class="muted">${esc(r.comment)}</span>` : ''}
    <button class="btn danger sm" data-action="revdel" data-id="${esc(r.id)}">Видалити</button></li>`;
  const DS = { pending: 'на перевірці', verified: 'підтверджено', rejected: 'відхилено' };
  return `${blockInfo}
    <div class="muted small">Пошта: ${esc(p.email || '—')}${p.email_confirmed_at ? '' : ' (не підтверджена)'} · Telegram: ${p.tg_linked ? 'підключено' : 'ні'} · Останній вхід: ${esc(fd2(p.last_sign_in_at))}</div>
    <form class="form" data-form="adminNote"><input type="hidden" name="id" value="${esc(p.id)}">
      <label>Внутрішня нотатка (бачите лише ви)<textarea name="note" rows="2" maxlength="2000" placeholder="Наприклад: домовились по телефону, просив не видаляти">${esc(d.note || '')}</textarea></label>
      <div class="actions"><button class="btn ghost sm" type="submit">Зберегти нотатку</button></div></form>
    <form class="form" data-form="adminMsg"><input type="hidden" name="id" value="${esc(p.id)}">
      <label>Написати користувачу (прийде в «Події» й у Telegram)<textarea name="text" rows="2" maxlength="500" required></textarea></label>
      <div class="actions"><button class="btn ghost sm" type="submit">Надіслати</button></div></form>
    ${venue ? `<h4>Зміни закладу (${d.shifts.length})</h4>${ul(d.shifts, (s) => `<li><b>${esc(s.role)}</b> · ${esc(fd2(s.starts_at))} · ${esc(SHIFT_STATUS[s.status] || s.status)} · відгуків: ${s.n_apps}</li>`, 'Змін немає.')}`
      : `<h4>Відгуки на зміни (${d.apps.length})</h4>${ul(d.apps, (a) => `<li><b>${esc(a.role)}</b> у «${esc(a.venue_name)}» · ${esc(fd2(a.starts_at))} · ${esc(APP_STATUS[a.status] || a.status)}</li>`, 'Відгуків немає.')}`}
    <h4>${venue ? 'Відкриті контакти' : 'Хто відкривав контакт'} (${d.unlocks.length})</h4>${ul(d.unlocks, (u) => `<li>${esc(fd2(u.created_at))} · ${venue ? esc(u.worker_name || 'виконавець') : esc(u.venue_name || 'заклад')} · ${money(u.amount)}${u.receipt ? ' · ' + esc(u.receipt) : ''}</li>`, 'Немає.')}
    <h4>Відгуки (${d.reviews.length})</h4>${ul(d.reviews, rv, 'Немає.')}
    ${venue ? '' : `<h4>Документи (${d.docs.length})</h4>${ul(d.docs, (x) => `<li>${esc(DOC_KINDS[x.kind] || x.kind)} · ${esc(x.file_name)} · ${esc(DS[x.status] || x.status)}${x.source === 'diia' ? ' · з Дії' : ''}</li>`, 'Немає.')}`}
    <h4>Дії адміністратора з цим акаунтом</h4>${ul(d.log, (l) => `<li>${esc(fd2(l.created_at))} · ${esc(LOG_LABELS[l.action] || l.action)}</li>`, 'Не було.')}`;
}

/* --- зміни --- */
function drawShifts() {
  const f = adf.shifts, now = Date.now(), in48 = now + 48 * 36e5;
  const list = adminShifts.filter((s) => {
    const t = new Date(s.starts_at).getTime();
    if (f === 'open' && !(s.status === 'open' && t > now)) return false;
    if (f === 'soon' && !(s.status === 'open' && t > now && t < in48)) return false;
    if (f === 'nobody' && !(s.status === 'open' && t > now && Number(s.n_apps) === 0)) return false;
    if (f === 'completed' && s.status !== 'completed') return false;
    if (f === 'cancelled' && s.status !== 'cancelled') return false;
    return adHas('shifts', [s.venue_name, s.role, s.district]);
  });
  adFill(list, adminShifts.length, (s) => {
    const kind = s.status === 'open' ? 'ok' : s.status === 'cancelled' ? 'bad' : '';
    const b = (st, t, cls = 'ghost') => `<button class="btn ${cls} sm" data-action="shiftset" data-id="${esc(s.id)}" data-st="${st}">${t}</button>`;
    const acts = [
      s.status === 'open' ? b('filled', 'Закрити набір') : '',
      s.status === 'filled' || s.status === 'cancelled' ? b('open', s.status === 'cancelled' ? 'Відновити' : 'Відкрити знову') : '',
      s.status !== 'completed' && s.status !== 'cancelled' ? b('completed', 'Завершено') : '',
      s.status !== 'cancelled' ? b('cancelled', 'Скасувати', 'danger') : '',
      !s.has_finance ? `<button class="btn danger sm" data-action="shiftdel" data-id="${esc(s.id)}">Видалити</button>` : '',
    ].join('');
    return `<div class="card"><div class="shift-head"><div><h3>${esc(s.role)} · ${esc(s.venue_name)}</h3>
      <div class="muted small">${esc(when(s.starts_at, s.ends_at))} · ${esc(num(s.hourly_rate))} грн/год · місць: ${s.slots}</div>
      <div class="muted small">Відгуків: ${s.n_apps}, прийнято: ${s.n_accepted}${s.district ? ' · ' + esc(s.district) : ''}${s.notes ? ' · ' + esc(s.notes) : ''}</div></div>
      <div class="actions">${pill(SHIFT_STATUS[s.status] || s.status, kind)}${s.has_finance ? pill('Є платежі', 'warn') : ''}</div></div>
      <div class="actions">${acts}</div></div>`;
  });
}

/* --- платежі --- */
function drawPay() {
  const list = adminPay.unlocks.filter((u) => adHas('pay', [u.venue_name, u.worker_name, u.receipt]));
  const RS = { pending: ['Повернення: очікує', 'warn'], approved: ['Повернено', 'ok'], rejected: ['Повернення відхилено', ''] };
  adFill(list, adminPay.unlocks.length, (u) => `<div class="card"><div class="shift-head"><div><h3>${esc(u.venue_name || 'Заклад')} → ${esc(u.worker_name || 'Виконавець')}</h3>
    <div class="muted small">${esc(fd2(u.created_at))} · квитанція ${esc(u.receipt || '—')} · ${esc(PAY_METHODS[u.method] === 'картку' ? 'картка' : (PAY_METHODS[u.method] || u.method || '—'))}${u.last4 ? ' •••• ' + esc(u.last4) : ''}</div></div>
    <div class="actions"><b>${money(u.amount)}</b>${u.refund_status ? pill(...(RS[u.refund_status] || [u.refund_status, ''])) : ''}</div></div></div>`);
}

/* --- відгуки --- */
function drawReviews() {
  const list = adminReviews.filter((r) => adHas('reviews', [r.author_name, r.subject_name, r.comment]));
  adFill(list, adminReviews.length, (r) => `<div class="card"><div class="shift-head"><div><h3>${esc(stars(r.rating))} · ${esc(r.subject_name || '—')}</h3>
    <div class="muted small">від ${esc(r.author_name || '—')} · зміна «${esc(r.shift_role)}» · ${esc(fd1(r.created_at))}</div>${r.comment ? `<p>${esc(r.comment)}</p>` : ''}</div>
    <button class="btn danger sm" data-action="revdel" data-id="${esc(r.id)}">Видалити</button></div></div>`, 'Відгуків ще немає.');
}

/* --- журнал --- */
function drawLog() {
  const list = adminLog.filter((l) => adHas('log', [LOG_LABELS[l.action], l.action, l.target_name, JSON.stringify(l.details)]));
  const det = (l) => {
    const d = l.details || {};
    if (l.action === 'broadcast') return `${d.audience} · отримувачів: ${d.count} · «${d.text}»`;
    if (l.action === 'block') return `${d.reason || 'без причини'}${d.cancelled_shifts ? ' · скасовано змін: ' + d.cancelled_shifts : ''}`;
    if (l.action === 'review_delete') return `${d.rating}★ «${d.comment || ''}»`;
    if (l.action.startsWith('shift_')) return d.role || '';
    if (l.action.startsWith('doc_')) return `${d.kind || ''} ${d.file || ''}`;
    if (l.action === 'account_edit') return Object.keys(d).join(', ');
    return d.note || '';
  };
  adFill(list, adminLog.length, (l) => `<div class="card log-row"><div><b>${esc(LOG_LABELS[l.action] || l.action)}</b>${l.target_name ? ' · ' + esc(l.target_name) : ''}
    <div class="muted small">${esc(det(l))}</div></div><div class="muted small">${esc(fd2(l.created_at))}</div></div>`, 'Журнал порожній.');
}

/* ---------- terms & refund ---------- */
function viewTerms() {
  const o = OPERATOR;
  show(`<section class="narrow legal"><h1 class="t-notify">Умови користування й публічна оферта</h1>
    <p class="muted">Остання редакція: ${POLICY_DATE}</p>
    <div class="card legal-body">
    <h2>1. Загальні положення</h2>
    <p>Ці умови є публічною пропозицією (офертою) ФОП ${esc(o.name)}, адреса: ${esc(o.address)} (далі — «Quick Shift»), укласти договір про користування сайтом Quick Shift (далі — «Платформа»). Користуючись Платформою, реєструючись або оплачуючи відкриття контакту, ви погоджуєтесь з цими умовами.</p>
    <h2>2. Що ми робимо</h2>
    <p>Quick Shift є інформаційним майданчиком. Ми показуємо анкети виконавців і зміни закладів, надсилаємо сповіщення та після оплати відкриваємо закладу контакт виконавця. Quick Shift <b>не є роботодавцем, агентством з працевлаштування чи стороною</b> домовленостей між закладом і виконавцем. Ми не гарантуємо, що виконавець вийде на зміну, а заклад запропонує роботу.</p>
    <h2>3. Вартість</h2>
    <ul>
      <li>Реєстрація, публікація змін, перегляд анкет і відгуки <b>безкоштовні</b>.</li>
      <li>Відкриття контакту одного виконавця коштує <b>${UNLOCK_PRICE} грн</b> і сплачується один раз за кожного виконавця. Повторний перегляд цього контакту безкоштовний.</li>
      <li>Для виконавців Платформа безкоштовна.</li>
      <li>Ціна може змінюватись. Нова ціна не впливає на вже сплачені контакти.</li>
    </ul>
    <h2>4. Оплата й відкриття контакту</h2>
    <p>Послуга вважається наданою в момент, коли контакт відкрито на екрані. Квитанцію з номером ви бачите одразу, історія платежів доступна в розділі «Мої оплати». Умови повернення коштів описано на сторінці <a href="#/refund">«Повернення коштів»</a>.</p>
    <h2>5. Розрахунки між закладом і виконавцем</h2>
    <p>Ставку, графік та оплату праці заклад і виконавець узгоджують між собою напряму. Заклад сам відповідає за оформлення відносин із виконавцем, виплату коштів й сплату податків відповідно до законодавства України. Quick Shift не приймає, не зберігає й не виплачує кошти за роботу.</p>
    <h2>6. Обов’язки користувачів</h2>
    <ul>
      <li>Надавати достовірні дані й актуальні документи.</li>
      <li>Заклад використовує отримані контакти лише для пропозиції роботи конкретному виконавцю, не передає їх третім особам і не додає до розсилок.</li>
      <li>Заборонено обходити оплату, збирати анкети автоматично, публікувати неправдиві зміни, ображати чи залякувати інших користувачів.</li>
      <li>Користувачу має бути не менше 16 років.</li>
    </ul>
    <h2>7. Відгуки й рейтинг</h2>
    <p>Залишити відгук можуть сторони, між якими було відкрито контакт, після завершення зміни. Ми можемо видалити відгук, який містить образи, персональні дані третіх осіб або явно неправдиву інформацію.</p>
    <h2>8. Обмеження доступу</h2>
    <p>Ми можемо тимчасово або остаточно обмежити доступ до Платформи, якщо користувач порушує ці умови або закон. Ви можете видалити акаунт, написавши нам.</p>
    <h2>9. Відповідальність</h2>
    <p>Quick Shift не відповідає за дії користувачів, якість виконаної роботи, збитки через неявку чи відмову, а також за перерви в роботі Платформи, спричинені не залежними від нас обставинами. Наша відповідальність перед користувачем обмежується сумою, яку він сплатив за відповідний контакт, якщо інше не встановлено законом.</p>
    <h2>10. Персональні дані</h2>
    <p>Як ми обробляємо дані, описано в <a href="#/privacy">Політиці конфіденційності</a>.</p>
    <h2>11. Застосовне право й спори</h2>
    <p>Умови регулюються законодавством України. Спір ми спершу намагаємось вирішити листуванням: ${esc(o.email)}. Якщо не вдалось, спір розглядає суд за законом.</p>
    <h2>12. Реквізити</h2>
    <p>ФОП ${esc(o.name)}<br>${esc(o.address)}<br>${esc(o.email)}</p>
    <h2>13. Зміни</h2>
    <p>Ми можемо змінювати умови. Нова редакція діє з моменту публікації на цій сторінці.</p>
    </div></section>`);
}

function viewAbout() {
  const o = OPERATOR;
  show(`<section class="narrow legal"><h1 class="t-notify">Про нас і контакти</h1>
    <div class="card legal-body">
    <h2>Що таке Quick Shift</h2>
    <p>Quick Shift — це сервіс, який швидко з’єднує заклади харчування Львова з людьми, готовими вийти на зміну: офіціантами, барменами, кухарями, бариста. Заклад публікує зміну або обирає виконавця в анкетах, а ми допомагаємо знайти людину за хвилини, а не за дні.</p>
    <h2>Як це працює</h2>
    <ul>
      <li><b>Виконавець</b> створює безкоштовний профіль, додає документи й обирає зміни поруч.</li>
      <li><b>Заклад</b> бачить анкети та відгуки. Щоб зв’язатися з виконавцем, відкриває його контакт: ${UNLOCK_PRICE} грн один раз за кожного виконавця.</li>
      <li>Ставку, графік і оплату праці заклад та виконавець узгоджують між собою напряму.</li>
    </ul>
    <p>Докладніше: <a href="#/how">як це працює</a>, <a href="#/terms">умови користування</a>, <a href="#/refund">повернення коштів</a>.</p>
    <h2>Оплата</h2>
    <p>Відкриття контакту можна оплатити карткою, через Apple Pay або Google Pay на захищеній сторінці monobank. Дані картки ми не отримуємо й не зберігаємо.</p>
    <h2>Контакти</h2>
    <p>Email: <a href="mailto:${esc(o.email)}">${esc(o.email)}</a><br>Місто: Львів. Питання про оплату, повернення, акаунт чи документи пишіть на цю адресу, ми відповідаємо на звернення електронною поштою.</p>
    <h2>Хто за цим стоїть</h2>
    <p>Сайт належить ФОП ${esc(o.name)}.<br>Адреса реєстрації: ${esc(o.address)}</p>
    </div></section>`);
}

function viewRefund() {
  const o = OPERATOR;
  show(`<section class="narrow legal"><h1 class="t-notify">Повернення коштів</h1>
    <p class="muted">Остання редакція: ${POLICY_DATE}</p>
    <div class="card legal-body">
    <p>Ви платите ${UNLOCK_PRICE} грн за відкриття контакту виконавця. Ми хочемо, щоб ви не платили за контакт, який не спрацював, тому повертаємо кошти у випадках нижче.</p>
    <h2>Коли ми повертаємо ${UNLOCK_PRICE} грн</h2>
    <ul>
      <li><b>Виконавець не відповідає.</b> Номер або Telegram недійсні, або виконавець не відповів після кількох спроб зв’язатись протягом доби.</li>
      <li><b>Дані в анкеті не відповідають дійсності.</b> Наприклад, виконавець явно не той, ким представився, або документ, що бачите в анкеті, неправдивий.</li>
      <li><b>Виконавець відмовився від співпраці</b> одразу після відкриття контакту, ще до будь-яких домовленостей.</li>
      <li><b>Подвійне списання або технічна помилка</b> на нашому боці.</li>
    </ul>
    <h2>Коли повернення не передбачене</h2>
    <ul>
      <li>Ви домовились із виконавцем, а потім передумали або знайшли іншого.</li>
      <li>Виконавець не вийшов на зміну чи погано працював після домовленості. Залиште відгук, це впливає на його рейтинг.</li>
      <li>Заявку подано пізніше ніж через 72 години після оплати.</li>
      <li>Ви передали контакт третім особам або порушили <a href="#/terms">умови користування</a>.</li>
    </ul>
    <h2>Як подати заявку</h2>
    <ol>
      <li>Відкрийте розділ «Мої оплати».</li>
      <li>Натисніть «Запросити повернення» біля потрібного платежу, оберіть причину й коротко опишіть, що сталося.</li>
      <li>Ми розглянемо заявку протягом 3 робочих днів і повідомимо про рішення на сайті та в Telegram.</li>
    </ol>
    <h2>Як і коли повертаємо кошти</h2>
    <p>Повертаємо на ту саму картку або спосіб оплати, яким ви платили. Банк зазвичай зараховує кошти протягом кількох робочих днів після нашого рішення. На одну оплату можна подати одну заявку.</p>
    <h2>Якщо ви не згодні з рішенням</h2>
    <p>Напишіть на ${esc(o.email)}, вкажіть номер квитанції. Ми ще раз розглянемо ситуацію. Це не обмежує ваших прав за законодавством про захист прав споживачів.</p>
    </div></section>`);
}

/* ---------- views: public ---------- */
function viewLanding() {
  const inn = !!session;
  const dash = '<a class="btn lg" href="#/">Мій кабінет</a>';
  const shown = show(`
  <section class="l-hero">
    <div class="l-pill l-in"><span class="l-dot"></span>Львів · HoReCa · робота на зміни за потреби</div>
    <h1 class="l-h1">
      <span class="l-line"><span>Зміна швидко.</span></span>
      <span class="l-line l2"><span>Сьогодні.<i class="l-under"></i></span></span>
    </h1>
    <p class="l-sub l-in d2">Людина на зміну за кілька хвилин. Домовляйтесь напряму, без посередників.</p>
    <div class="l-cta l-in d3">
      ${inn ? dash : '<a class="btn lg" href="#/signup?role=venue">Я заклад</a><a class="btn lg white" href="#/signup?role=worker">Шукаю зміну</a>'}
    </div>
    <a class="l-mapbtn l-in d3" href="#/map"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14"/></svg><span><b>Карта змін у Львові</b><small>Дивіться, де шукають людей просто зараз. Без реєстрації</small></span><i aria-hidden="true">→</i></a>
    <div class="l-strip">
    <div class="l-float w f1" aria-hidden="true"><b>Бариста</b><small>Галицький · 18:00</small><strong>900 ₴</strong></div>
    <div class="l-float o f2" aria-hidden="true"><b>Кухар</b><small>Личаків · 12:00</small><strong>1 100 ₴</strong></div>
    <div class="l-float k f3" aria-hidden="true"><b>Офіціант</b><small>Сихів · 19:00</small><strong>800 ₴</strong></div>
    <div class="l-float w f4" aria-hidden="true"><b>Адміністратор</b><small>Шевченківський · 20:00</small><strong>1 000 ₴</strong></div>
    </div>
    <button type="button" class="scroll-hint" data-action="scrollnext" aria-label="Прокрутити вниз"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
  </section>

  <section id="how" class="l-wrap" style="padding-top:96px">
    <div class="l-eyebrow rv">Як це працює</div>
    <h2 class="l-h2 rv">Три кроки до закритої зміни</h2>
    <div class="l-steps">
      <div class="l-card rv"><div class="l-num">1</div><h3>Заклад публікує зміну</h3><p>Роль, час, ставка — це займає хвилину. Виконавці теж залишають свою анкету.</p></div>
      <div class="l-card rv s2"><div class="l-num">2</div><h3>Виконавці відгукуються</h3><p>Ви бачите ім’я, рейтинг, навички й досвід. Сповіщення приходять у Telegram.</p></div>
      <div class="l-card rv s3"><div class="l-num">3</div><h3>Відкрийте контакт — ${UNLOCK_PRICE} ₴</h3><p>Платите лише за того, хто вам підходить. Далі домовляєтесь напряму.</p></div>
    </div>
    <p style="margin-top:24px"><a class="btn ghost" href="#/how">Розповісти докладніше</a></p>
  </section>

  <section class="l-wrap l-aud">
    <div id="venue" class="l-box white rv">
      <div class="l-eyebrow">Для закладів</div>
      <h3>Не вистачає людей на вечір?</h3>
      <p>Опублікуйте зміну або перегляньте анкети. Контакт виконавця відкривається за ${UNLOCK_PRICE} ₴.</p>
      ${inn ? '<a class="btn" href="#/">Мій кабінет</a>' : '<a class="btn" href="#/signup?role=venue">Створити зміну</a>'}
    </div>
    <div id="worker" class="l-box orange rv s2">
      <div class="l-eyebrow">Для виконавців</div>
      <h3>Шукаєте роботу на сьогодні?</h3>
      <p>Обирайте зміни поруч і відгукуйтесь в один клік. Для виконавців це безкоштовно.</p>
      ${inn ? '<a class="btn white" href="#/">Мій кабінет</a>' : '<a class="btn white" href="#/signup?role=worker">Знайти зміну</a>'}
    </div>
  </section>

  <section id="lmap" class="l-wrap">
    <div class="l-eyebrow rv">Карта змін</div>
    <h2 class="l-h2 rv">Так виглядатиме карта змін у Львові</h2>
    <div id="lmap-box" class="rv"></div>
    <p class="l-disc">* Це лише візуалізація: заклади, час і ціни на мітках умовні та показують, як виглядатиме карта. Справжні зміни дивіться на сторінці карти.</p>
    <p style="margin-top:14px"><a class="btn ghost" href="#/map">Відкрити карту змін</a></p>
  </section>

  <section class="l-wrap">
    <div class="l-eyebrow rv">Для виконавців</div>
    <h2 class="l-h2 rv">Усе для зміни в одному місці</h2>
    <div class="l-steps l-feat">
      <div class="l-card rv"><h3>Пропозиції вам</h3><p>Оберіть ролі й райони, і стрічка покаже лише те, що підходить.</p></div>
      <div class="l-card rv s2"><h3>Мій календар</h3><p>Усі зміни за днями: час, заклад, що мати з собою. Додайте в календар телефону з нагадуванням.</p></div>
      <div class="l-card rv s3"><h3>Маршрут в один клік</h3><p>Від карточки зміни одразу до навігації до закладу.</p></div>
    </div>
  </section>

  <section class="l-wrap">
    <div class="l-eyebrow rv">Чим ми відрізняємось</div>
    <h2 class="l-h2 rv">Прозоро, швидко й тільки про HoReCa</h2>
    <div class="l-cmp rv" role="table">
      <div class="r h" role="row"><span></span><b>Quick Shift</b><b>Агенції та універсальні сервіси</b></div>
      <div class="r" role="row"><span>Ціна для закладу</span><b>${UNLOCK_PRICE} ₴ за контакт, одноразово</b><em>Зазвичай за запитом або відсоток</em></div>
      <div class="r" role="row"><span>Для виконавця</span><b>Безкоштовно</b><em>Залежить від сервісу</em></div>
      <div class="r" role="row"><span>Хто обирає людину</span><b>Заклад сам, з анкет і відгуків</b><em>Часто підбирає посередник</em></div>
      <div class="r" role="row"><span>Фокус</span><b>Кав’ярні, ресторани, бари Львова</b><em>Усі сфери й міста</em></div>
      <div class="r" role="row"><span>Старт</span><b>У браузері, без встановлення</b><em>Заявка або застосунок</em></div>
      <div class="r" role="row"><span>Довіра</span><b>Документи, ШІ-перевірка, відгуки закладів</b><em>За правилами сервісу</em></div>
    </div>
  </section>

  <section class="l-faq">
    <h2 class="l-h2 rv" style="margin-bottom:24px">Питання та відповіді</h2>
    <div class="row rv"><b>Скільки коштує для закладу?</b><p>Публікація змін і перегляд анкет безкоштовні. Контакт виконавця відкривається за ${UNLOCK_PRICE} ₴, одноразово, лише за тих, хто вам підходить.</p></div>
    <div class="row rv s2"><b>Як перевіряєте виконавців?</b><p>Профіль, документи, відгуки закладів і рейтинг після кожної зміни.</p></div>
    <div class="row rv s3"><b>Хто платить виконавцю?</b><p>Заклад, напряму, за домовленістю між вами. Quick Shift не бере участі в розрахунках і не є роботодавцем.</p></div>
  </section>

  <section class="l-wrap" style="padding-bottom:72px">
    <div class="l-final rv">
      <h2>Зміна швидко. <span>Сьогодні.</span></h2>
      ${inn ? '<a class="btn brand lg" href="#/">Мій кабінет</a>' : '<a class="btn brand lg" href="#/signup">Зареєструватись</a>'}
    </div>
  </section>`);
  const my = seq;
  shown.then(() => {   // show() підміняє DOM після анімації переходу, тому шукаємо блок карти лише після неї
    if (my !== seq) return;
    const lm = document.getElementById('lmap-box');
    if (!lm) return;
    const go = () => viewMap(my, { into: 'lmap-box', demo: true }).catch(() => { const t = document.getElementById('lmap-box'); if (t) t.innerHTML = '<div class="empty">Карту не вдалося завантажити.</div>'; });
    if ('IntersectionObserver' in window) { const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { io.disconnect(); go(); } }, { rootMargin: '300px' }); io.observe(lm); } else go();
  });
}

function viewHow() {
  const step = (n, t, p, cls = '') => `<div class="hw-step rv${n === 2 ? ' s2' : n === 3 ? ' s3' : ''}"><div class="hw-card ${cls}"><div class="hw-num">${n}</div><h3>${t}</h3><p>${p}</p></div></div>`;
  show(`
  <section class="hw-hero">
    <div class="l-pill l-in"><span class="l-dot"></span>Львів · HoReCa · робота на зміни на запит</div>
    <h1 class="l-h1 hw-h1"><span class="l-line"><span>Як це</span></span><span class="l-line l2"><span>працює<i class="l-under"></i></span></span></h1>
    <p class="l-sub l-in d2">Від анкети до домовленості за кілька хвилин. Ми лише з’єднуємо вас, а умови й оплату ви узгоджуєте напряму.</p>
    <div class="l-cta l-in d3"><a class="btn lg" href="#/how" data-action="go" data-to="hw-venue">Я заклад</a><a class="btn lg white" href="#/how" data-action="go" data-to="hw-worker">Шукаю зміну</a></div>
  </section>

  <section id="hw-venue" class="l-wrap hw-sec">
    <div class="l-eyebrow rv">Для закладів</div>
    <h2 class="l-h2 rv">Знайдіть людину на зміну за чотири кроки</h2>
    <div class="hw-grid">
      ${step(1, 'Опублікуйте зміну', 'Роль, дата, час, орієнтовна ставка й нотатка. Це безкоштовно й займає хвилину.')}
      ${step(2, 'Отримайте відгуки', 'Бачите ім’я, рейтинг, навички та досвід. Телефон і Telegram поки приховані. Можна й самим переглянути анкети.')}
      ${step(3, `Відкрийте контакт — ${UNLOCK_PRICE} ₴`, 'Оплата за конкретного виконавця, доступні Apple Pay та Google Pay. Телефон і Telegram одразу на екрані.', 'hot')}
      ${step(4, 'Домовтесь напряму', 'Час, ставка, оплата — між вами й виконавцем. Після зміни залиште відгук, це допоможе іншим.')}
    </div>
    <p style="margin-top:34px"><a class="btn" href="#/signup?role=venue">Створити зміну</a></p>
  </section>

  <section id="hw-worker" class="hw-dark">
    <div class="hw-in">
      <div class="l-eyebrow rv">Для виконавців</div>
      <h2 class="l-h2 rv">Робота на зміни поруч, і це безкоштовно</h2>
      <div class="hw-grid dark">
        ${step(1, 'Створіть анкету', 'Ім’я, навички, досвід, санітарна книжка. Ваш телефон і Telegram приховані від усіх.')}
        ${step(2, 'Відгукуйтесь на зміни', 'Обирайте зміни у своєму районі й відгукуйтесь в один клік. Нові зміни приходять у Telegram.')}
        ${step(3, 'Заклад відкриває контакт', 'Ви отримуєте сповіщення, що вами зацікавились. Заклад сам платить за відкриття, вам це нічого не коштує.', 'hot')}
        ${step(4, 'Домовтесь і працюйте', 'Ставку й графік узгоджуєте із закладом напряму. Після зміни отримуєте відгук і рейтинг.')}
      </div>
      <p style="margin-top:34px"><a class="btn white" href="#/signup?role=worker">Знайти зміну</a></p>
    </div>
  </section>

  <section class="l-wrap hw-price">
    <div class="hw-cost l-card rv"><div class="l-eyebrow">Скільки коштує</div><div class="hw-sum">${UNLOCK_PRICE} ₴</div><b>за один відкритий контакт</b>
      <ul class="hw-list"><li>Публікація змін, 0 ₴</li><li>Перегляд анкет, 0 ₴</li><li>Відгуки виконавців, 0 ₴</li><li>Для виконавців, 0 ₴</li></ul></div>
    <div class="hw-roles rv s2">
      <div class="l-card"><h3>Що робить Quick Shift</h3><p>Показує анкети й зміни, відкриває контакт після оплати, надсилає сповіщення й зберігає рейтинги.</p></div>
      <div class="l-card"><h3>Що робить заклад</h3><p>Обирає виконавця, домовляється про умови й сам оплачує працю.</p></div>
      <div class="l-card"><h3>Що робить виконавець</h3><p>Підтримує свою анкету актуальною й виходить на зміну за домовленістю із закладом.</p></div>
    </div>
  </section>

  <section class="l-faq">
    <h2 class="l-h2 rv" style="margin-bottom:24px">Часті запитання</h2>
    <div class="row rv"><b>Чому контакт платний?</b><p>Ви платите лише тоді, коли знайшли того, хто підходить. Жодних абонплат і комісій із зарплати.</p></div>
    <div class="row rv s2"><b>Хто платить виконавцю?</b><p>Заклад, напряму, за домовленістю між вами. Quick Shift не бере участі в розрахунках і не є роботодавцем.</p></div>
    <div class="row rv s3"><b>Як ви перевіряєте виконавців?</b><p>Анкета, документи, відгуки закладів і рейтинг після кожної зміни.</p></div>
    <div class="row rv"><b>Чи платять виконавці?</b><p>Ні. Для виконавців усе безкоштовно.</p></div>
  </section>

  <section class="l-wrap" style="padding-bottom:72px">
    <div class="l-final rv">
      <h2>Готові знайти людину <span>на сьогодні?</span></h2>
      <a class="btn brand lg" href="#/signup">Зареєструватись</a>
    </div>
  </section>`);
}

function viewAuth(mode, params) {
  const signup = mode === 'signup';
  const role = params.get('role') === 'worker' ? 'worker' : 'venue';
  show(`
  <section class="narrow">
    <h1>${signup ? 'Реєстрація' : 'Вхід'}</h1>
    ${DIIA_READY ? `<div class="card diia-card">${diiaBtn(signup ? 'Зареєструватись через' : 'Увійти через')}${signup ? '<p class="muted small">Ім’я та документи буде підставлено автоматично, заповнювати вручну не потрібно</p>' : ''}<div class="or"><span>${signup ? 'або заповніть вручну' : 'або з поштою'}</span></div></div>` : ''}
    <form class="card form" data-form="${mode}">
      ${signup ? `
      <fieldset class="seg"><legend>Хто ви?</legend>
        <label><input type="radio" name="role" value="venue" ${role === 'venue' ? 'checked' : ''}><span>Заклад</span></label>
        <label><input type="radio" name="role" value="worker" ${role === 'worker' ? 'checked' : ''}><span>Шукаю зміни</span></label>
      </fieldset>
      <label>Ім’я<input name="full_name" required autocomplete="name"></label>
      <label>Телефон або Telegram<input name="phone" required autocomplete="tel"></label>` : ''}
      <label>Пошта<input type="email" name="email" required autocomplete="email"></label>
      <label>Пароль<input type="password" name="password" required minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      ${signup ? '<p class="muted small">Виконавець: ваш телефон або Telegram прихований, його бачить лише заклад, який відкрив контакт.</p><label class="terms"><input type="checkbox" name="agree"><span>Мені є 16 років. Погоджуюсь з <a href="#/terms" target="_blank">умовами користування</a> і <a href="#/privacy" target="_blank">політикою конфіденційності</a>.</span></label>' : ''}
      <button class="btn" type="submit">${signup ? 'Створити акаунт' : 'Увійти'}</button>
      ${signup ? '' : '<p class="muted small" style="margin:0"><a href="#/forgot">Забули пароль?</a></p>'}
    </form>
    <p class="muted">${signup ? 'Вже є акаунт? <a href="#/login">Увійти</a>' : 'Ще немає акаунта? <a href="#/signup">Зареєструватись</a>'}</p>
  </section>`);
}

function viewForgot() {
  show(`
  <section class="narrow">
    <h1>Відновлення пароля</h1>
    <p class="muted">Введіть пошту, з якою реєструвались. Ми надішлемо посилання, за яким можна задати новий пароль.</p>
    <form class="card form" data-form="forgot">
      <label>Пошта<input type="email" name="email" required autocomplete="email"></label>
      <button class="btn" type="submit">Надіслати посилання</button>
    </form>
    <p class="muted"><a href="#/login">Повернутись до входу</a></p>
  </section>`);
}
function viewReset() {
  show(`
  <section class="narrow">
    <h1>Новий пароль</h1>
    <form class="card form" data-form="reset">
      <label>Новий пароль<input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
      <label>Повторіть пароль<input type="password" name="password2" required minlength="8" autocomplete="new-password"></label>
      <button class="btn" type="submit">Зберегти пароль</button>
    </form>
  </section>`);
}

/* ---------- views: venue ---------- */
const venueSetupHtml = () => `
  <section class="narrow">
    <h1>Розкажіть про ваш заклад</h1>
    <p class="muted">Це бачитимуть виконавці біля ваших змін. Працюємо по всьому Львову.</p>
    <form class="card form" data-form="venue">
      <label>Назва<input name="name" required maxlength="80"></label>
      <label>Тип<select name="venue_type">${options(VENUE_TYPES)}</select></label>
      <label>Район<select name="district">${options(DISTRICTS)}</select></label>
      <label>Адреса<input name="address" required maxlength="160" placeholder="вулиця, номер"></label>
      <button class="btn" type="submit">Зберегти</button>
    </form>
  </section>`;

async function loadDirectory(ids) {
  const { data, error } = await sb.rpc('worker_directory', ids ? { p_ids: ids } : {});
  if (error) throw error;
  return data || [];
}

/* контакти: телефон або Telegram */
const contactInfo = (raw) => {
  const v = String(raw || '').trim();
  if (/^@\w{4,}$/.test(v)) return { tg: v };
  const d = v.replace(/[^\d+]/g, '');
  if (d.replace(/\D/g, '').length >= 9) return { tel: v, href: 'tel:' + d };
  return { text: v };
};
const contactBtns = (raw) => {
  const c = contactInfo(raw);
  if (c.tg) return `<strong>${esc(c.tg)}</strong><a class="btn ghost sm" href="https://t.me/${esc(c.tg.slice(1))}" target="_blank" rel="noopener">Telegram</a>`;
  if (c.tel) return `<strong>${esc(c.tel)}</strong><a class="btn ghost sm" href="${esc(c.href)}">Зателефонувати</a>`;
  return `<strong>${esc(c.text || '—')}</strong>`;
};

/* документи: до оплати видно, що вони є, але не самі файли */
const DOC_SHORT = { sanitary: 'Санітарна книжка', id: 'Документ особи', other: 'Інший документ' };
function docChip(x, unlocked) {
  const name = (DOC_SHORT[x.kind] || x.kind) + (x.source === 'diia' ? ' (Дія)' : '');
  const st = x.status === 'verified' ? ' <b>✓</b>' : ' <small>на перевірці</small>';
  return unlocked && x.path
    ? `<button type="button" class="dc open" data-action="opendoc" data-path="${esc(x.path)}">📄 ${esc(name)}${st} · Переглянути</button>`
    : `<span class="dc">🔒 ${esc(name)}${st}</span>`;
}
const docsRow = (d) => `<div class="actions docs-row"><span class="muted small docs-l">Документи:</span>${d.docs?.length ? d.docs.map((x) => docChip(x, d.unlocked)).join('') : '<span class="dc none">Документів ще не додано</span>'}</div>`;

function reviewBox(shiftId, subjectId, label) {
  return `<div class="review"><select aria-label="${esc(label)}">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${'★'.repeat(n)}</option>`).join('')}</select>
    <input class="rc" maxlength="300" placeholder="Коротко про зміну (необов’язково)" aria-label="Коментар">
    <button class="btn ghost sm" data-action="review" data-shift="${esc(shiftId)}" data-subject="${esc(subjectId)}">${esc(label)}</button></div>`;
}

/* одна анкета виконавця (картка в каталозі або рядок у зміні) */
function workerBlock(d, o = {}) {
  const meta = [d.rating_count ? `★ ${Number(d.rating_avg).toFixed(1)} (${d.rating_count})` : 'нові на платформі'];
  if (d.shifts_completed) meta.push(`змін: ${d.shifts_completed}`);
  if (d.district) meta.push(`${d.district} р-н`);
  const side = d.unlocked
    ? `${pill('Контакт відкрито', 'ok')}${contactBtns(d.phone)}`
    : `<span class="lock">🔒 +380 •• ••• •• ••</span><a class="btn brand sm" href="#/unlock?w=${esc(d.worker_id)}${o.shift ? '&s=' + esc(o.shift) : ''}">Відкрити контакт · ${UNLOCK_PRICE} ₴</a>`;
  const skills = (d.skills || []).map((s) => pill(s)).join('');
  const rev = o.canReview && d.unlocked && !o.reviewed ? reviewBox(o.shift, d.worker_id, 'Оцінити') : '';
  const sum = o.sums?.[d.worker_id] ? sumHtml(d.worker_id, o.sums[d.worker_id]) : d.rating_count ? `<div data-sum="${esc(d.worker_id)}" hidden></div>` : '';
  return `<div class="wk-top"><div><h3>${esc(d.name)}</h3><div class="muted small">${esc(meta.join(' · '))}</div></div><div class="actions">${side}</div></div>
    ${skills ? `<div class="actions">${skills}</div>` : ''}${docsRow(d)}
    ${d.experience ? `<p class="muted small">${esc(d.experience)}</p>` : ''}${sum}${rev}`;
}

async function viewVenue(my) {
  const uid = session.user.id;
  const { data: venues, error } = await sb.from('venues').select('*').eq('owner_id', uid).order('created_at');
  if (error) throw error;
  if (my !== seq) return;
  if (!venues.length) return show(venueSetupHtml());
  const venue = venues[0];
  const [sh, rv] = await Promise.all([
    sb.from('shifts').select('*, applications(id, status, worker_id, checked_in_at, checked_out_at)').eq('venue_id', venue.id).order('starts_at', { ascending: false }),
    sb.from('reviews').select('shift_id, subject_id').eq('author_id', uid),
  ]);
  if (sh.error) throw sh.error;
  const shifts = sh.data || [];
  const reviewed = new Set((rv.data || []).map((r) => `${r.shift_id}:${r.subject_id}`));
  const ids = [...new Set(shifts.flatMap((s) => s.applications.filter((a) => a.status !== 'withdrawn').map((a) => a.worker_id)))];
  const dir = ids.length ? await loadDirectory(ids) : [];
  const byId = Object.fromEntries(dir.map((d) => [d.worker_id, d]));
  const sumRows = ids.length ? (await sb.from('review_summaries').select('*').in('subject_id', ids)).data || [] : [];
  const sums = Object.fromEntries(sumRows.map((x) => [x.subject_id, x]));
  const stale = dir.filter((d) => d.rating_count && sums[d.worker_id]?.review_count !== d.rating_count).map((d) => d.worker_id);
  if (my !== seq) return;
  const tomorrow = ymd(new Date(Date.now() + 864e5));
  const form = `
  <details class="card" ${shifts.length ? '' : 'open'}>
    <summary>+ Нова зміна</summary>
    <form class="form" data-form="shift">
      <input type="hidden" name="venue_id" value="${esc(venue.id)}">
      <div class="grid">
        <label>Роль<select name="role">${options(SHIFT_ROLES)}</select></label>
        <label>Дата<input type="date" name="date" min="${ymd(new Date())}" value="${tomorrow}" required></label>
        <label>Початок<input type="time" name="start" value="18:00" required></label>
        <label>Кінець<input type="time" name="end" value="23:00" required></label>
        <label>Орієнтовна ставка, грн/год<input type="number" name="rate" min="5" max="5000" step="5" value="130" required></label>
        <label>Скільки людей<input type="number" name="slots" min="1" max="50" value="1" required></label>
      </div>
      <label>Нотатка для виконавця<textarea name="notes" maxlength="500" placeholder="Форма одягу, що робити, до кого підійти"></textarea></label>
      <button class="btn" type="submit">Опублікувати зміну</button>
    </form>
  </details>`;
  const cards = shifts.map((s) => {
    const apps = s.applications.filter((a) => a.status !== 'withdrawn');
    const open = s.status === 'open' && !isPast(s.starts_at);
    const past = isPast(s.ends_at);
    const rows = apps.filter((x) => byId[x.worker_id]).map((x) => {
      const d = byId[x.worker_id];
      const ctl = x.status === 'pending' && !past
        ? `<div class="actions app-ctl"><button class="btn sm" data-action="acceptApp" data-id="${esc(x.id)}">Прийняти</button><button class="btn ghost sm" data-action="rejectApp" data-id="${esc(x.id)}">Відхилити</button></div>`
        : x.status === 'accepted' ? `<div class="actions app-ctl">${pill('Ви прийняли відгук', 'ok')}</div>${attendVenue(x, s)}`
        : x.status === 'completed' || x.status === 'no_show' ? attendVenue(x, s)
        : x.status === 'rejected' ? `<div class="actions app-ctl">${pill('Відгук відхилено')}</div>` : '';
      return `<div class="wk-row">${workerBlock(d, { shift: s.id, canReview: past, reviewed: reviewed.has(`${s.id}:${d.worker_id}`), sums })}${ctl}</div>`;
    }).join('');
    return `<article class="card shift">
      <div class="shift-head"><div><h3>${esc(s.role)}</h3><div class="muted">${esc(when(s.starts_at, s.ends_at))}</div><div class="muted small">≈ ${esc(num(s.hourly_rate))} грн/год · умови й оплату узгоджуєте з виконавцем</div></div>
        <div class="actions">${pill(apps.length ? `${apps.length} ${apps.length === 1 ? 'відгук' : apps.length < 5 ? 'відгуки' : 'відгуків'}` : 'без відгуків')}${pill(SHIFT_STATUS[s.status] || s.status, s.status === 'open' ? 'warn' : s.status === 'cancelled' ? 'bad' : 'ok')}${open ? `<button class="btn danger sm" data-action="closeShift" data-id="${s.id}">Закрити</button>` : ''}</div></div>
      ${s.notes ? `<p class="muted small">${esc(s.notes)}</p>` : ''}
      <div class="apps">${rows || '<p class="muted small">Поки ніхто не відгукнувся. Можна переглянути <a href="#/workers">анкети виконавців</a>.</p>'}</div>
    </article>`;
  }).join('');
  show(`<div class="page-head"><h1>${esc(venue.name)}</h1><p class="muted">${esc([venue.venue_type, venue.district && venue.district + ' район', venue.address].filter(Boolean).join(' · '))}</p></div>
    <div class="card note">Quick Shift допомагає знайти виконавця. Телефон і Telegram відкриваються після оплати ${UNLOCK_PRICE} ₴. Умови роботи й оплату ви узгоджуєте з виконавцем напряму.</div>
    ${form}
    <div class="list">${cards || '<div class="empty">Змін ще немає. Опублікуйте першу, і виконавці її побачать.</div>'}</div>`);
  refreshSummaries(stale);
}

function refreshSummaries(ids) {
  ids.forEach(async (id) => {
    try {
      const { data } = await sb.functions.invoke('review-summary', { body: { subject_id: id } });
      if (data?.summary) document.querySelectorAll(`[data-sum="${id}"]`).forEach((el) => { el.outerHTML = sumHtml(id, data); });
    } catch { /* підсумок — додатковий, помилку не показуємо */ }
  });
}

/* каталог виконавців */
let dirCache = [];
const wf = { role: '', district: '', verified: false };
const WF_ROLES = ['Бариста', 'Офіціант', 'Бармен', 'Кухар', 'Адміністратор'];
function drawWorkers() {
  const stem = (r) => r.toLowerCase().slice(0, 5);
  const list = dirCache.filter((d) => (!wf.role || (d.skills || []).some((s) => s.toLowerCase().includes(stem(wf.role))))
    && (!wf.district || d.district === wf.district) && (!wf.verified || d.verified));
  show(`<div class="page-head"><h1>Виконавці</h1></div>
    <div class="card note">Перегляд анкет безкоштовний. Телефон і Telegram відкриваються за ${UNLOCK_PRICE} ₴ за кожного виконавця, одноразово. Документи (наприклад, санітарну книжку) видно в анкеті одразу як «імпортовані», а переглянути самі файли можна після відкриття контакту.</div>
    <div class="actions fchips"><button class="fchip ${wf.role ? '' : 'on'}" data-action="wfilter" data-k="role" data-v="">Усі ролі</button>${WF_ROLES.map((r) => `<button class="fchip ${wf.role === r ? 'on' : ''}" data-action="wfilter" data-k="role" data-v="${esc(r)}">${esc(r)}</button>`).join('')}
      <select class="fchip fsel ${wf.district ? 'on' : ''}" data-filter="district" aria-label="Район"><option value="">Район: усі</option>${DISTRICTS.map((x) => `<option ${wf.district === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <button class="fchip ${wf.verified ? 'on' : ''}" data-action="wfilter" data-k="verified" data-v="${wf.verified ? '' : '1'}">Перевірені</button></div>
    <div class="list">${list.map((d) => `<article class="card wk">${workerBlock(d)}</article>`).join('') || '<div class="empty">За цими фільтрами нікого немає. Спробуйте змінити їх.</div>'}</div>`);
}
async function viewWorkers(my) {
  const dir = await loadDirectory();
  if (my !== seq) return;
  dirCache = dir;
  drawWorkers();
}

/* оплата за відкриття контакту */
async function viewUnlock(my, params) {
  const id = params.get('w');
  const sid = params.get('s');
  const [d] = await loadDirectory(id ? [id] : []);
  if (my !== seq) return;
  if (!d) return message('Не знайдено', 'Такої анкети немає.');
  if (d.unlocked) { location.hash = `#/contact?w=${id}`; return; }
  const s = sid ? (await sb.from('shifts').select('role, starts_at, ends_at').eq('id', sid).maybeSingle()).data : null;
  const venue = (await sb.from('venues').select('name').eq('owner_id', session.user.id).maybeSingle()).data;
  const live = (await sb.rpc('payments_mode')).data === 'live';
  if (my !== seq) return;
  show(`<section class="narrow wide-ish"><h1>Відкрити контакт</h1>
    <div class="card form">
      <div class="shift-head"><div><h3>${esc(d.name)}${d.skills?.length ? ' · ' + esc(d.skills.slice(0, 2).join(', ')) : ''}</h3>${s ? `<div class="muted">${esc(when(s.starts_at, s.ends_at))}${venue ? ' · ' + esc(venue.name) : ''}</div>` : `<div class="muted small">${esc(d.rating_count ? `★ ${Number(d.rating_avg).toFixed(1)} (${d.rating_count})` : 'нові на платформі')}${d.district ? ' · ' + esc(d.district) + ' р-н' : ''}</div>`}</div>${pill('Очікує оплати', 'warn')}</div>
      <div class="line"><span>Телефон і Telegram виконавця</span><strong>${money(UNLOCK_PRICE)}</strong></div>
      <div class="line total"><span>Разом до оплати</span><strong>${money(UNLOCK_PRICE)}</strong></div>
      <p class="muted small">Оплата одноразова. Контакт залишається у вас у розділі «Мої оплати». Документи виконавця теж можна буде переглянути.</p>
    </div>
    <form class="card form paybox${live ? ' live' : ''}" data-form="unlock">
      <input type="hidden" name="w" value="${esc(id)}"><input type="hidden" name="s" value="${esc(sid || '')}">
      ${live ? `<div class="pay-opt" role="radiogroup" aria-label="Спосіб оплати"><label class="pay-opt-row"><input type="radio" name="live_pm" checked><span>Онлайн-оплата карткою</span><span class="pay-logos"><img src="assets/gpay.svg" alt="Google Pay" height="24"><img src="assets/applepay.svg" alt="Apple Pay" height="24"></span></label></div>
      <p class="muted small pay-note"><img src="assets/plata.svg" alt="plata by mono" height="22">Оплата відбувається на захищеній сторінці monobank, після неї ви повернетесь сюди, і контакт відкриється.</p>` : ''}
      <fieldset class="pm"${live ? ' hidden' : ''}><legend>Спосіб оплати</legend>
        <label><input type="radio" name="method" value="apple"><span><i class="pm-ico apple" aria-hidden="true"></i>Apple Pay</span></label>
        <label><input type="radio" name="method" value="google"><span><i class="pm-ico google" aria-hidden="true"></i>Google Pay</span></label>
        <label><input type="radio" name="method" value="mono" checked><span><i class="pm-ico mono" aria-hidden="true"></i>monopay</span></label>
        <label><input type="radio" name="method" value="card"><span><i class="pm-ico cc" aria-hidden="true"></i>Картка</span></label>
      </fieldset>
      <label class="terms"><input type="checkbox" name="terms"><span>Погоджуюсь з <a href="#/terms" target="_blank">умовами сервісу (договір-оферта)</a> і <a href="#/refund" target="_blank">умовами повернення</a>. Розумію, що умови й оплату праці я узгоджую з виконавцем напряму.</span></label>
      <button class="btn brand paygo" type="submit"><span class="g-card">Сплатити ${money(UNLOCK_PRICE)}</span><span class="g-apple">Сплатити через Apple Pay</span><span class="g-google">Сплатити через Google Pay</span><span class="g-mono">Сплатити через monopay</span></button>
      ${live ? '' : '<p class="muted small testmode">Тестовий режим: кошти поки не списуються.</p>'}
    </form>
    <div class="card note"><strong>🔒 Безпечна оплата</strong><span class="muted">Дані картки обробляє банк-еквайр monobank. Quick Shift їх не бачить і не зберігає.</span></div>
  </section>`);
}

/* повернення з банку: чекаємо підтвердження оплати і відкриваємо контакт */
async function viewPaid(my, params) {
  const id = params.get('i');
  if (!id) { location.hash = '#/workers'; return; }
  show('<section class="narrow"><h1>Перевіряємо оплату</h1><div class="card"><div class="ring" aria-hidden="true" style="margin:8px auto"></div><p class="muted" style="text-align:center">Це займе кілька секунд…</p></div></section>');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let last = null;
  for (let i = 0; i < 20; i++) {
    if (my !== seq) return;
    const r = await sb.functions.invoke('create-unlock-payment', { body: { action: 'status', id } });
    last = r.data || null;
    if (last?.unlocked) {
      payTarget = `#/contact?w=${last.worker_id}`;
      openPaySheet(`<div class="tg-check big"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg></div>
        <h2 class="rise">Оплачено</h2><div class="amount rise">${money(UNLOCK_PRICE)}</div>
        <p class="muted rise">Телефон і Telegram виконавця вже відкрито.</p>
        <button class="btn rise" type="button" data-action="paydone">Переглянути контакт</button>`);
      clearTimeout(payTimer);
      payTimer = setTimeout(() => actions.paydone(), calm ? 1200 : 2600);
      return;
    }
    if (['failure', 'expired', 'reversed', 'error'].includes(last?.status)) break;
    await wait(2000);
  }
  if (my !== seq) return;
  const wid = last?.worker_id;
  if (['failure', 'expired', 'reversed', 'error'].includes(last?.status)) {
    return message('Оплата не пройшла', `Гроші не списано${last?.reason ? ' (' + last.reason + ')' : ''}. Спробуйте ще раз або іншим способом.`, wid ? `#/unlock?w=${wid}` : '#/workers', 'Спробувати ще раз');
  }
  return message('Платіж обробляється', 'Банк ще підтверджує оплату. Контакт з’явиться у «Мої оплати» одразу після підтвердження. Якщо кошти списано, а контакту немає, напишіть нам на quickshift.lviv@gmail.com.', '#/payments', 'Мої оплати');
}

/* контакт відкрито */
async function viewContact(my, params) {
  const id = params.get('w');
  const [d] = await loadDirectory(id ? [id] : []);
  if (my !== seq) return;
  if (!d) return message('Не знайдено', 'Такої анкети немає.');
  if (!d.unlocked) { location.hash = `#/unlock?w=${id}`; return; }
  const u = (await sb.from('contact_unlocks').select('*').eq('worker_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle()).data || {};
  const c = contactInfo(d.phone);
  const meta = [d.rating_count ? `★ ${Number(d.rating_avg).toFixed(1)} (${d.rating_count})` : 'нові на платформі', (d.skills || []).join(', '), d.district && d.district + ' р-н'].filter(Boolean).join(' · ');
  const copy = c.tel || c.tg || c.text || '';
  show(`<section class="narrow wide-ish ct-done"><div class="tg-check"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg></div>
    <h1>Контакт відкрито</h1>
    <div class="card form ct-card"><div class="shift-head"><div><h3>${esc(d.name)}</h3><div class="muted small">${esc(meta)}</div></div>${pill(`Оплачено ${UNLOCK_PRICE} грн`, 'ok')}</div>
      <div class="line"><span class="muted">${c.tg ? 'Telegram' : 'Телефон'}</span>${contactBtns(d.phone)}</div>
      ${docsRow(d)}
      <div class="actions"><button class="btn ghost sm" data-action="copy" data-text="${esc(copy)}">Скопіювати</button></div>
      <p class="muted small">Домовтесь із виконавцем про час, ставку й оплату напряму. Quick Shift не бере участі в розрахунках і не є роботодавцем.</p>
      <p class="muted small">Квитанція № ${esc(u.receipt || '—')}${u.method ? ' · ' + esc(PAY_METHODS[u.method] === 'картку' ? 'картка' : PAY_METHODS[u.method]) : ''}</p>
    </div>
    <div class="actions" style="justify-content:center"><a class="btn" href="#/venue">До моїх змін</a><a class="btn ghost" href="#/workers">До каталогу</a></div></section>`);
}

/* мої оплати (заклад) */
let lastUnlocks = [];
async function viewPayments(my) {
  const [{ data, error }, rf] = await Promise.all([sb.from('contact_unlocks').select('*').order('created_at', { ascending: false }), sb.from('refund_requests').select('*')]);
  if (error) throw error;
  const list = data || [];
  const refunds = Object.fromEntries((rf.data || []).map((r) => [r.unlock_id, r]));
  const dir = list.length ? await loadDirectory([...new Set(list.map((x) => x.worker_id))]) : [];
  if (my !== seq) return;
  const byId = Object.fromEntries(dir.map((d) => [d.worker_id, d]));
  lastUnlocks = list.map((x) => ({ ...x, name: byId[x.worker_id]?.name || 'Виконавець', skills: (byId[x.worker_id]?.skills || []).join(', ') }));
  const month = kyivMonth(new Date());
  const spent = list.filter((x) => kyivMonth(x.created_at) === month).reduce((t, x) => t + Number(x.amount), 0);
  const last4v = list.find((x) => x.last4)?.last4 || profile.venue_last4;
  const RF_ST = { pending: ['Повернення розглядається', 'warn'], approved: ['Кошти повернуто', 'ok'], rejected: ['У поверненні відмовлено', ''] };
  const RF_REASON = { unreachable: 'Виконавець не відповідає', wrong_data: 'Дані в анкеті не відповідають дійсності', refused: 'Виконавець відмовився від співпраці', duplicate: 'Подвійне списання або технічна помилка', other: 'Інша причина' };
  const rows = lastUnlocks.map((x) => {
    const r = refunds[x.id];
    const canRefund = !r && Date.now() - new Date(x.created_at).getTime() < 72 * 36e5;
    const st = r ? pill(...(RF_ST[r.status] || [r.status, ''])) : pill('Оплачено', 'ok');
    const form = canRefund ? `<details class="rf"><summary>Запросити повернення</summary><form class="form" data-form="refund"><input type="hidden" name="unlock" value="${esc(x.id)}">
        <label>Причина<select name="reason">${Object.entries(RF_REASON).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
        <label>Коментар (необов’язково)<textarea name="comment" rows="2" maxlength="500" placeholder="Що саме сталося: коли й скільки разів ви намагались зв’язатись"></textarea></label>
        <p class="muted small">Заявку можна подати протягом 72 годин після оплати. <a href="#/refund" target="_blank">Умови повернення</a></p>
        <button class="btn sm" type="submit">Надіслати заявку</button></form></details>` : '';
    const note = r ? `<div class="muted small">${esc(RF_REASON[r.reason] || '')}${r.admin_note ? ' · ' + esc(r.admin_note) : ''}</div>` : '';
    return `<div class="line pay-row"><div><strong>${esc(x.name)}${x.skills ? ' · ' + esc(x.skills) : ''}</strong>
      <div class="muted small">${esc(dtf.format(new Date(x.created_at)))} · квитанція ${esc(x.receipt || '—')}</div>${note}</div>
      <div class="actions"><strong>${money(x.amount)}</strong>${st}<a class="btn ghost sm" href="#/contact?w=${esc(x.worker_id)}">Контакт</a></div>${form}</div>`;
  }).join('');
  show(`<div class="page-head"><h1>Мої оплати</h1></div>
    <div class="stats">
      <div class="card"><div class="muted small">Відкрито контактів</div><div class="big">${list.length}</div></div>
      <div class="card"><div class="muted small">Витрачено цього місяця</div><div class="big">${money(spent)}</div></div>
      <div class="card"><div class="muted small">Спосіб оплати</div><div class="big">${last4v ? '•••• ' + esc(last4v) : '—'}</div><div class="muted small">Додається під час першої оплати карткою</div></div>
    </div>
    <div class="card ledger"><h3>Історія платежів</h3>${rows || '<p class="muted">Платежів ще немає. Відкрийте контакт виконавця в розділі «Виконавці» або у відгуках на вашу зміну.</p>'}
      ${list.length ? `<div class="actions"><button class="btn ghost sm" data-action="exportPayments">Завантажити чеки</button></div>` : ''}</div>`);
}

/* ---------- views: worker ---------- */
function shiftLine(s) {
  const v = s.venues || {};
  return `<div class="muted">${esc(when(s.starts_at, s.ends_at))}</div>
    <div class="muted small">≈ ${esc(num(s.hourly_rate))} грн/год</div>
    <div class="muted small">${esc([v.name, v.district && v.district + ' р-н', v.address].filter(Boolean).join(' · '))}</div>`;
}

const availCard = (on) => `<div class="card avail ${on ? 'on' : 'off'}">
    <div><strong>${on ? 'Я шукаю роботу' : 'Анкета прихована'}</strong>
    <span class="muted small">${on ? 'Заклади бачать вашу анкету (без контактів) і можуть запропонувати зміну.' : 'Заклади не бачать вашу анкету в списку. Ви можете відгукуватись на зміни.'}</span></div>
    <button type="button" class="tgl" role="switch" aria-checked="${on}" aria-label="Показувати анкету закладам" data-action="avail" data-on="${on}"><i></i></button></div>`;


/* ---------- v2: персональна стрічка, календар, маршрут ---------- */
const hoursOf = (s) => (new Date(s.ends_at) - new Date(s.starts_at)) / 36e5;
const PREF_KEY = 'qs_prefs_v1';
const loadPrefs = () => { try { const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); return { roles: p.roles || [], districts: p.districts || [], only: p.only !== false }; } catch { return { roles: [], districts: [], only: true }; } };
const savePrefs = (p) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch {} };
const dayKey = (iso) => ymd(new Date(iso));
function dayLabel(iso) {
  const d = new Date(iso), t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - t) / 864e5);
  if (diff === 0) return 'Сьогодні';
  if (diff === 1) return 'Завтра';
  return new Intl.DateTimeFormat('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
}
const mapsLink = (v) => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(['Львів', v?.address || v?.name].filter(Boolean).join(', '));
const needDocs = (role) => /Хостес|Адміністратор/.test(role) ? 'Документ особи (ID)' : 'Санітарна книжка і документ особи';
const routeBtn = (v) => `<a class="btn ghost sm" href="${mapsLink(v)}" target="_blank" rel="noopener">Маршрут</a>`;
function matchPrefs(s, p) {
  const v = s.venues || {};
  const roleOk = !p.roles.length || p.roles.includes(s.role);
  const distOk = !p.districts.length || p.districts.includes(v.district);
  return roleOk && distOk;
}
function prefsPanel(p) {
  const chip = (kind, name, on) => `<button type="button" class="fchip${on ? ' on' : ''}" data-action="pref" data-kind="${kind}" data-v="${esc(name)}">${esc(name)}</button>`;
  return `<div class="card prefs"><div class="prefs-head"><strong>Пропозиції вам</strong>
      <button type="button" class="tgl" role="switch" aria-checked="${p.only}" aria-label="Показувати лише мої" data-action="pref-only" data-on="${p.only}"><i></i></button></div>
    <p class="muted small">Оберіть ролі й райони, і ми покажемо зміни, що вам підходять. Налаштування зберігаються на цьому пристрої.</p>
    <div class="muted small prefs-l">Ролі</div><div class="chips">${SHIFT_ROLES.map((r) => chip('roles', r, p.roles.includes(r))).join('')}</div>
    <div class="muted small prefs-l">Райони</div><div class="chips">${DISTRICTS.map((r) => chip('districts', r, p.districts.includes(r))).join('')}</div></div>`;
}
function icsFor(s) {
  const z = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const v = s.venues || {};
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Quick Shift//UK', 'BEGIN:VEVENT', `UID:${s.id}@quickshift.group`, `DTSTAMP:${z(new Date().toISOString())}`, `DTSTART:${z(s.starts_at)}`, `DTEND:${z(s.ends_at)}`,
    `SUMMARY:${(s.role + ' · ' + (v.name || 'Quick Shift')).replace(/[,;]/g, ' ')}`, `LOCATION:${['Львів', v.address].filter(Boolean).join(' ').replace(/[,;]/g, ' ')}`, 'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Зміна через 2 години', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
  return lines.join('\r\n');
}
let FEED_CACHE = [];


/* умовні зміни для візуалізації карти на лендингу (не з бази) */
function demoShifts() {
  const H = 36e5, t0 = Date.now(), at = (h) => new Date(t0 + h * H).toISOString();
  const rows = [
    ['Бариста', 'Кав’ярня', 'Галицький', 49.8419, 24.0315, 3, 8, 155],
    ['Офіціант', 'Ресторан', 'Галицький', 49.8440, 24.0262, 5, 6, 170],
    ['Кухар', 'Ресторан', 'Шевченківський', 49.8530, 24.0120, 4, 9, 210],
    ['Бармен', 'Бар', 'Франківський', 49.8350, 24.0230, 22, 6, 190],
    ['Посудомийник', 'Ресторан', 'Залізничний', 49.8395, 23.9940, 6, 7, 140],
    ['Адміністратор', 'Кав’ярня', 'Личаківський', 49.8397, 24.0495, 27, 8, 185],
    ['Офіціант', 'Ресторан', 'Сихівський', 49.7840, 24.0600, 30, 5, 160],
    ['Бариста', 'Кав’ярня', 'Личаківський', 49.8330, 24.0420, 2, 6, 150],
  ];
  return rows.map(([role, type, district, lat, lng, h0, len, rate], i) => ({
    id: 'demo-' + i, role, starts_at: at(h0), ends_at: at(h0 + len), hourly_rate: rate, slots: 1 + (i % 2), notes: '',
    venues: { id: 'demo-v' + i, name: type + ' (приклад)', venue_type: type, district, address: '', lat, lng },
  }));
}

async function viewMap(my, opts = {}) {
  const worker = !!session && profile?.role === 'worker';
  const uid = session?.user?.id || null;
  const lock = !session && !opts.into; // гість на повній сторінці карти: розмита демо-карта + реєстрація
  if (lock) opts = { ...opts, demo: true };
  let shifts, applied = new Map();
  if (opts.demo) {
    shifts = demoShifts();
  } else if (session) {
    const [s, a] = await Promise.all([
      sb.from('shifts').select('*, venues(id, owner_id, name, venue_type, district, address, lat, lng)').eq('status', 'open').gt('starts_at', new Date().toISOString()).order('starts_at'),
      worker ? sb.from('applications').select('shift_id, status').eq('worker_id', uid) : Promise.resolve({ data: [] }),
    ]);
    if (s.error) throw s.error;
    shifts = s.data || []; applied = new Map((a.data || []).map((x) => [x.shift_id, x.status]));
  } else {
    const { data, error } = await sb.rpc('public_map_shifts');
    if (error) throw error;
    shifts = (data || []).map((r) => ({ id: r.id, role: r.role, starts_at: r.starts_at, ends_at: r.ends_at, hourly_rate: r.hourly_rate, slots: r.slots, notes: '', venues: { id: r.venue_id, name: r.venue_name, venue_type: r.venue_type, district: r.district, address: r.address, lat: r.lat, lng: r.lng } }));
  }
  if (my !== seq) return;
  if (!opts.into) document.body.dataset.page = 'map';
  const target = opts.into ? () => document.getElementById(opts.into) : null;
  await renderMap({ sb, uid, mode: opts.demo ? 'guest' : worker ? 'worker' : session ? 'view' : 'guest', demo: !!opts.demo, embed: !!opts.into, shifts, applied, num, tf, hoursOf, dayLabel, mapsLink, needDocs, prefs: worker ? loadPrefs() : { roles: [], districts: [], only: false }, matchPrefs, toast },
    opts.into ? (html) => { const t = target(); if (t) t.innerHTML = html; } : lock ? (html) => showNow(`<div class="mp-lock"><div class="mp-lock-in" aria-hidden="true">${html}</div><div class="mp-lock-ov"><div class="mp-lock-card"><h2>Карта змін для своїх</h2><p>Зареєструйтесь безкоштовно, щоб бачити живі зміни у закладах Львова, ціни та час.</p><a class="btn" href="#/signup?role=worker">Реєстрація</a><a class="mp-lock-login" href="#/login">Вже є акаунт? Увійти</a></div></div></div>`) : showNow, my, (m) => m === seq);
}

async function viewCalendar(my) {
  const uid = session.user.id;
  const ap = await sb.from('applications').select('*, shifts(*, venues(name, district, address, owner_id))').eq('worker_id', uid).in('status', ['pending', 'accepted']).order('created_at', { ascending: false });
  if (ap.error) throw ap.error;
  if (my !== seq) return;
  const up = (ap.data || []).filter((a) => a.shifts && !isPast(a.shifts.ends_at)).sort((a, b) => new Date(a.shifts.starts_at) - new Date(b.shifts.starts_at));
  FEED_CACHE = up.map((a) => a.shifts);
  const groups = new Map();
  up.forEach((a) => { const k = dayKey(a.shifts.starts_at); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); });
  const hrs = up.reduce((n, a) => n + hoursOf(a.shifts), 0);
  const html = [...groups.entries()].map(([k, list]) => `<h3 class="cal-day">${esc(dayLabel(list[0].shifts.starts_at))}</h3>` + list.map((a) => {
    const s = a.shifts, v = s.venues || {};
    return `<article class="card shift cal-item"><div class="shift-head"><div><h3>${esc(s.role)}</h3>
      <div class="cal-time">${esc(tf.format(new Date(s.starts_at)))} – ${esc(tf.format(new Date(s.ends_at)))}</div>
      <div class="muted small">${esc([v.name, v.district && v.district + ' р-н', v.address].filter(Boolean).join(' · '))}</div>
      <div class="muted small">≈ ${esc(num(Math.round(s.hourly_rate * hoursOf(s))))} грн за зміну</div></div>
      <div class="actions">${pill(APP_STATUS[a.status] || a.status, a.status === 'pending' ? 'warn' : 'ok')}${routeBtn(v)}<button class="btn ghost sm" data-action="ics" data-id="${s.id}">У календар</button>${attendWorker(a, s)}</div></div>
      <p class="muted small">Що мати з собою: ${esc(needDocs(s.role))}.</p></article>`;
  }).join('')).join('');
  show(`<div class="page-head"><h1>Мій календар</h1><p class="muted">Зміни, на які ви відгукнулись. ${up.length ? `Попереду: ${up.length} · ≈ ${Math.round(hrs * 10) / 10} год.` : ''}</p></div>
    <div class="list">${html || '<div class="empty">Запланованих змін поки немає. <a href="#/shifts">Знайти зміну</a></div>'}</div>`);
}

async function viewFeed(my) {
  const uid = session.user.id;
  const [s, a, wd] = await Promise.all([
    sb.from('shifts').select('*, venues(name, venue_type, district, address)').eq('status', 'open').gt('starts_at', new Date().toISOString()).order('starts_at'),
    sb.from('applications').select('shift_id, status').eq('worker_id', uid),
    sb.from('worker_details').select('show_profile').eq('worker_id', uid).maybeSingle(),
  ]);
  if (s.error) throw s.error;
  if (my !== seq) return;
  const applied = new Map((a.data || []).map((x) => [x.shift_id, x.status]));
  const prefs = loadPrefs();
  const all = s.data || [];
  FEED_CACHE = all;
  const hasPrefs = prefs.roles.length || prefs.districts.length;
  const list = prefs.only && hasPrefs ? all.filter((x) => matchPrefs(x, prefs)) : all;
  const cards = list.map((x) => {
    const v = x.venues || {};
    const mine = hasPrefs && matchPrefs(x, prefs);
    return `<article class="card shift">
      <div class="shift-head"><div><h3>${esc(x.role)} ${mine ? '<span class="pill ok">Для вас</span>' : ''}</h3>
        <div class="day-tag">${esc(dayLabel(x.starts_at))}</div>${shiftLine(x)}</div>
        <div class="actions">${pill(`місць: ${x.slots}`)}${applied.has(x.id)
          ? pill(APP_STATUS[applied.get(x.id)] || 'Ви відгукнулись', 'ok')
          : `<button class="btn sm" data-action="apply" data-id="${x.id}">Відгукнутись</button>`}${routeBtn(v)}</div></div>
      ${x.notes ? `<p class="muted small">${esc(x.notes)}</p>` : ''}
      <p class="muted small need">Що потрібно: ${esc(needDocs(x.role))}. Ставка й оплата, напряму із закладом.</p></article>`;
  }).join('');
  const empty = all.length && !list.length ? 'За вашими налаштуваннями змін поки немає. Вимкніть фільтр «Пропозиції вам» або змініть райони.' : 'Відкритих змін поки немає. Заходьте пізніше.';
  show(`<div class="page-head"><h1>Відкриті зміни</h1><p class="muted">Львів. Відгукніться, і заклад побачить вашу анкету.</p></div>
    ${availCard(wd.data?.show_profile !== false)}
    ${prefsPanel(prefs)}
    <div class="card note">Заклад побачить ваше ім’я, рейтинг, навички й досвід. Телефон і Telegram відкриються, лише якщо заклад обере вас і відкриє контакт. Для вас це безкоштовно.</div>
    <div class="list">${cards || `<div class="empty">${empty}</div>`}</div>`);
}

async function viewMy(my) {
  const uid = session.user.id;
  const [ap, rv, un] = await Promise.all([
    sb.from('applications').select('*, shifts(*, venues(name, district, address, owner_id))').eq('worker_id', uid).order('created_at', { ascending: false }),
    sb.from('reviews').select('shift_id, subject_id').eq('author_id', uid),
    sb.rpc('my_views'),
  ]);
  if (ap.error) throw ap.error;
  if (my !== seq) return;
  const reviewed = new Set((rv.data || []).map((r) => `${r.shift_id}:${r.subject_id}`));
  const opened = new Set((un.data || []).map((x) => x.venue_owner_id));
  const cards = (ap.data || []).filter((a) => a.shifts).map((a) => {
    const s = a.shifts;
    const owner = s.venues?.owner_id;
    const isOpen = opened.has(owner) && a.status !== 'withdrawn';
    let actions = '';
    if (a.status === 'pending' && !isPast(s.starts_at)) actions += `<button class="btn ghost sm" data-action="withdraw" data-id="${a.id}">Скасувати відгук</button>`;
    if (owner && isOpen && isPast(s.ends_at) && !reviewed.has(`${s.id}:${owner}`)) actions += reviewBox(s.id, owner, 'Оцінити заклад');
    actions += attendWorker(a, s);
    const st = isOpen ? pill('Заклад відкрив ваш контакт', 'ok') : pill(APP_STATUS[a.status] || a.status, a.status === 'withdrawn' || a.status === 'rejected' ? '' : 'warn');
    return `<article class="card shift"><div class="shift-head"><div><h3>${esc(s.role)}</h3>${shiftLine(s)}</div>
      <div class="actions">${st}${actions}</div></div>
      ${isOpen ? '<div class="card note">Заклад побачив ваш номер і напише вам або зателефонує. Умови й оплату ви узгоджуєте напряму.</div>' : ''}</article>`;
  }).join('');
  show(`<div class="page-head"><h1>Мої відгуки</h1></div>
    <div class="list">${cards || '<div class="empty">Ви ще не відгукувались. <a href="#/shifts">Подивитись відкриті зміни</a></div>'}</div>`);
}

async function viewProfile(my) {
  const uid = session.user.id;
  const [{ data: d, error }, docsRes] = await Promise.all([
    sb.from('worker_details').select('*').eq('worker_id', uid).maybeSingle(),
    sb.from('documents').select('*').eq('owner_id', uid).order('created_at', { ascending: false }),
  ]);
  if (error) throw error;
  if (my !== seq) return;
  const w = d || {};
  const docs = docsRes.data || [];
  const docRows = docs.map((x) => `<div class="doc"><div><strong>${esc(DOC_KINDS[x.kind] || x.kind)}</strong><div class="muted small">${esc(x.file_name)}${x.source === 'diia' ? ' · отримано з Дії' : ''}</div>${x.ai_note ? `<div class="small doc-note ${x.status === 'rejected' ? 'bad' : ''}">${esc(x.ai_note)}</div>` : ''}</div>
    <div class="actions">${pill(...(DOC_STATUS[x.status] || [x.status, '']))}<button type="button" class="btn ghost sm" data-action="opendoc" data-path="${esc(x.file_path)}">Відкрити</button><button type="button" class="btn ghost sm" data-action="deldoc" data-id="${x.id}" data-path="${esc(x.file_path)}">Видалити</button></div></div>`).join('');
  const docsHtml = `<div class="docs"><h3>Документи</h3><p class="muted small">Заклади бачать, що документи імпортовано, але відкрити файли зможуть лише після того, як відкриють ваш контакт.</p>
    ${diiaBtn('Імпортувати документи з')}
    ${docRows || ''}
    <form class="dropzone" data-form="doc"><select name="kind">${Object.entries(DOC_KINDS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
      <label class="filepick"><span>+ Завантажити документ</span><small>PDF, JPG або PNG, до 10 МБ</small><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" required></label>
      <button class="btn ghost sm" type="submit">Надіслати</button></form>
    <p class="muted small docs-safe">Документи зберігаються в закритому сховищі й ніде не публікуються. Їх бачите ви, адміністратор Quick Shift (для перевірки) і лише ті заклади, які відкрили ваш контакт. Ми не передаємо їх третім особам і не використовуємо для реклами. Файл обробляє автоматична перевірка, щоб розпізнати тип документа. Видалити документ можна будь-коли кнопкою «Видалити». Докладніше в <a href="#/privacy" target="_blank">політиці конфіденційності</a>.</p></div>`;
  show(`<section class="narrow"><h1>Профіль</h1>
    ${availCard(w.show_profile !== false)}
    <div class="card"><div class="actions">${pill(w.verified ? 'Перевірений' : 'Ще не перевірений', w.verified ? 'ok' : 'warn')}${w.rating_count ? pill(`★ ${Number(w.rating_avg).toFixed(1)} (${w.rating_count})`) : ''}${w.no_shows ? pill(`невиходів: ${w.no_shows}`, 'bad') : ''}<a class="btn ghost sm" href="#/views">Хто бачив мою анкету</a></div></div>
    <form class="card form" data-form="profile">
      <label>Ім’я<input name="full_name" required value="${esc(profile.full_name)}"></label>
      <label>Телефон або Telegram<input name="phone" required value="${esc(profile.phone)}"><span class="muted small" style="font-weight:400">Приховано. Заклад побачить контакт лише після того, як відкриє його за ${UNLOCK_PRICE} ₴.</span></label>
      <label>Район<select name="district"><option value="">Не вказано</option>${options(DISTRICTS, w.district)}</select></label>
      <label>Що вмієте (через кому)<input name="skills" value="${esc((w.skills || []).join(', '))}" placeholder="бариста, офіціант, кухар"></label>
      <label>Досвід<textarea name="experience" maxlength="1000" placeholder="Де працювали і скільки">${esc(w.experience)}</textarea></label>
      <button class="btn" type="submit">Зберегти</button>
    </form>
    <div class="card">${docsHtml}</div>
    <div class="card note sup-cta"><div><b>Потрібна допомога?</b><div class="muted small">Напишіть у підтримку, ми відповімо на сайті.</div></div><a class="btn sm" href="#/support">Написати</a></div></section>`);
}

async function viewViews(my) {
  const { data, error } = await sb.rpc('my_views');
  if (error) throw error;
  if (my !== seq) return;
  const list = data || [];
  const df = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long' });
  const rows = list.map((x) => `<div class="line"><div><strong>${esc(x.venue_name || 'Заклад')}</strong><div class="muted small">${esc([x.district && x.district + ' р-н', x.venue_type && x.venue_type.toLowerCase()].filter(Boolean).join(' · '))}</div><div class="muted small">${esc(df.format(new Date(x.created_at)))}</div></div>${pill('Відкрили контакт', 'ok')}</div>`).join('');
  show(`<div class="page-head"><h1>Хто бачив мою анкету</h1></div>
    <div class="stats">
      <div class="card"><div class="muted small">Відкрили контакт</div><div class="big">${list.length}</div></div>
      <div class="card"><div class="muted small">Вартість для вас</div><div class="big">0 грн</div></div>
    </div>
    <div class="card ledger"><h3>Заклади</h3>${rows || '<p class="muted">Поки ніхто не відкривав ваш контакт. Заповніть профіль і документи, і відгукуйтесь на зміни.</p>'}</div>
    <div class="card note"><span class="muted">Виконавці користуються Quick Shift безкоштовно. Ваш телефон бачить лише заклад, який відкрив контакт.</span></div>`);
}

/* ---------- чат підтримки ---------- */
let supportTimer = null;
function supportBubbles(msgs, admin) {
  if (!msgs.length) return `<div class="empty">${admin ? 'Повідомлень ще немає.' : 'Напишіть нам, і ми відповімо тут. Зазвичай протягом робочого дня.'}</div>`;
  return msgs.map((m) => {
    const mine = admin ? m.from_admin : !m.from_admin;
    return `<div class="sup-msg${mine ? ' me' : ''}"><div class="sup-b">${esc(m.body).replace(/\n/g, '<br>')}</div><span class="muted small">${m.from_admin ? 'Підтримка · ' : ''}${esc(dtf.format(new Date(m.created_at)))}</span></div>`;
  }).join('');
}
async function viewSupport(my) {
  const uid = session.user.id;
  const load = async () => { const { data, error } = await sb.from('support_messages').select('*').eq('user_id', uid).order('created_at'); if (error) throw error; return data || []; };
  const msgs = await load();
  if (my !== seq) return;
  show(`<section class="narrow"><h1>Підтримка</h1><p class="muted">Питання про зміни, оплату чи акаунт? Напишіть, ми відповімо тут, а також надішлемо сповіщення.</p>
    <div class="sup-box"><div class="sup-list" id="sup-list">${supportBubbles(msgs, false)}</div>
    <form class="sup-form" data-form="support"><textarea name="body" rows="2" maxlength="2000" placeholder="Ваше повідомлення" required></textarea><button class="btn" type="submit">Надіслати</button></form></div></section>`);
  const list = document.getElementById('sup-list'); if (list) list.scrollTop = list.scrollHeight;
  let last = msgs.length;
  supportTimer = setInterval(async () => {
    try {
      const l = document.getElementById('sup-list'); if (!l || my !== seq) return clearInterval(supportTimer);
      const m = await load(); if (m.length === last) return;
      last = m.length; l.innerHTML = supportBubbles(m, false); l.scrollTop = l.scrollHeight;
    } catch { /* повторимо за наступним тактом */ }
  }, 8000);
}

const BOT = 'Quickshift_bot';
const TG_VENUE = ['Новий відгук на вашу зміну', 'Виконавець скасував відгук', 'Підтвердження: контакт відкрито, оплата 80 грн', 'Новий відгук про ваш заклад'];
const TG_WORKER = ['Заклад відкрив ваш контакт і може вам написати', 'Нагадування за 2 години до зміни', 'Зміну скасовано закладом', 'Новий відгук про вас і перевірка документів'];
async function viewNotify(my) {
  const { data, error } = await sb.rpc('my_telegram_link');
  if (error) throw error;
  if (my !== seq) return;
  if (data.linked && tgWaiting) { tgWaiting = false; return tgSuccess(); }
  tgWaiting = !data.linked;
  const url = `https://t.me/${BOT}?start=${encodeURIComponent(data.code)}`;
  const { data: items } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(40);
  if (my !== seq) return;
  const nf = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
  const feed = (items || []).length
    ? (items).map((n) => `<${n.link ? `a href="${esc(n.link)}"` : 'div'} class="note${n.read_at ? '' : ' new'}"><div>${esc(n.text)}</div><span class="muted small">${nf.format(new Date(n.created_at))}</span></${n.link ? 'a' : 'div'}>`).join('')
    : `<p class="muted">Сповіщень поки немає. Тут з’являтиметься все важливе: відгуки, оплати, нагадування про зміни.</p>`;
  if ((items || []).some((n) => !n.read_at)) { await sb.rpc('mark_notifications_read'); unread = 0; renderNav(); }
  show(`<section class="narrow"><h1>Сповіщення</h1>
    <div class="notes">${feed}</div>
    <div class="card note sup-cta"><div><b>Потрібна допомога?</b><div class="muted small">Напишіть у підтримку, ми відповімо на сайті.</div></div><a class="btn sm" href="#/support">Написати</a></div>
    <h2 class="t-notify" style="margin:18px 0 0;font-size:22px">Отримувати в Telegram</h2>
    <div class="card form">
      <p class="${data.linked ? 'tg-status' : ''}">${data.linked ? `${pill('Підключено', 'ok')}<span>Усе важливе приходитиме вам у Telegram.</span>` : 'Підключіть бота, щоб одразу дізнаватись про важливе:'}</p>
      <ul class="tg-list">${(profile.role === 'venue' ? TG_VENUE : TG_WORKER).map((t) => `<li>${t}</li>`).join('')}</ul>
      ${data.linked
        ? `<button class="btn ghost" data-action="tgoff">Відключити</button>`
        : `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Підключити Telegram</a><p class="muted small">Відкриється чат із ботом, натисніть «Start». Потім поверніться сюди, ми самі помітимо підключення.</p><button class="btn ghost sm" data-action="tgcheck">Я підключив(ла)</button>`}
    </div></section>`);
  if (!data.linked) pollTelegram(my);
}

function pollTelegram(my) {
  clearInterval(tgPoll);
  const tick = async () => {
    if (my !== seq || !location.hash.startsWith('#/notify')) return clearInterval(tgPoll);
    const { data } = await sb.rpc('my_telegram_link');
    if (my !== seq) return;
    if (data?.linked) { clearInterval(tgPoll); tgWaiting = false; tgSuccess(); }
  };
  tgPoll = setInterval(tick, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); }, { once: true });
}

function tgSuccess() {
  const back = prevHash || (profile?.role === 'venue' ? '#/venue' : '#/shifts');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  show(`<section class="narrow tg-done"><div class="tg-check"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg></div>
    <h1>Telegram підключено</h1><p class="muted">Тепер сповіщення приходитимуть у чат. Повертаємо вас назад…</p></section>`);
  setTimeout(() => { if (location.hash.startsWith('#/notify')) location.hash = back; }, calm ? 900 : 2100);
}

/* ---------- actions & forms ---------- */

/* ---------- підтвердження виходу на зміну ---------- */
const hm = (iso) => tf.format(new Date(iso));
function attendWorker(a, sh) {
  if (a.status !== 'accepted') return '';
  const start = new Date(sh.starts_at).getTime(), now = Date.now();
  if (a.checked_out_at) return `<div class="attend ok">Зміну завершено о ${esc(hm(a.checked_out_at))}. Заклад підтвердить відпрацьований час.</div>`;
  if (a.checked_in_at) return `<div class="attend ok">Ви на місці з ${esc(hm(a.checked_in_at))}</div><button class="btn sm" data-action="checkout" data-id="${a.id}">Завершив зміну</button>`;
  if (now > start - 60 * 6e4 && now < new Date(sh.ends_at).getTime() + 6 * 36e5) return `<button class="btn sm" data-action="checkin" data-id="${a.id}">Я на місці</button>`;
  if (now <= start - 60 * 6e4) return `<div class="attend">Кнопка «Я на місці» з’явиться за годину до початку</div>`;
  return '';
}
function attendVenue(a, sh) {
  if (a.status === 'completed') return `<div class="attend ok">Зміну відпрацьовано${a.checked_in_at ? ` · прийшов(ла) о ${esc(hm(a.checked_in_at))}` : ''}${a.checked_out_at ? `, пішов(ла) о ${esc(hm(a.checked_out_at))}` : ''}</div>`;
  if (a.status === 'no_show') return `<div class="attend bad">Позначено: не вийшов(ла)</div>`;
  if (a.status !== 'accepted') return '';
  const started = new Date(sh.starts_at) < new Date();
  const info = a.checked_out_at ? `Завершив(ла) о ${hm(a.checked_out_at)}` : a.checked_in_at ? `На місці з ${hm(a.checked_in_at)}` : started ? 'Ще не відмітився(лась)' : '';
  return `${info ? `<div class="attend${a.checked_in_at ? ' ok' : ''}">${esc(info)}</div>` : ''}${started ? `<div class="actions app-ctl"><button class="btn sm" data-action="appDone" data-id="${a.id}">Відпрацював(ла)</button><button class="btn ghost sm" data-action="appNoShow" data-id="${a.id}">Не вийшов(ла)</button></div>` : ''}`;
}

async function setApp(id, status, ok) {
  const { error } = await sb.from('applications').update({ status }).eq('id', id);
  if (error) throw error;
  toast(ok);
  await route();
}

let payTarget = '#/venue';
const actions = {
  pref: async (d) => { const p = loadPrefs(); const arr = p[d.kind]; const i = arr.indexOf(d.v); if (i >= 0) arr.splice(i, 1); else arr.push(d.v); savePrefs(p); route(); },
  'pref-only': async (d) => { const p = loadPrefs(); p.only = d.on !== 'true'; savePrefs(p); route(); },
  ics: async (d) => { const sh = FEED_CACHE.find((x) => x.id === d.id); if (!sh) return; const url = URL.createObjectURL(new Blob([icsFor(sh)], { type: 'text/calendar' })); const a = document.createElement('a'); a.href = url; a.download = 'quick-shift-zmina.ics'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); toast('Зміну додано у файл календаря'); },
  avail: async (d, el) => {
    const turnOn = d.on !== 'true';
    const card = el.closest('.avail');
    const paint = (on) => {
      card.classList.toggle('on', on); card.classList.toggle('off', !on);
      el.setAttribute('aria-checked', String(on)); el.dataset.on = String(on);
      const box = card.firstElementChild; box.classList.add('swap');
      setTimeout(() => {
        box.querySelector('strong').textContent = on ? 'Я шукаю роботу' : 'Анкета прихована';
        box.querySelector('span').textContent = on ? 'Заклади бачать вашу анкету (без контактів) і можуть запропонувати зміну.' : 'Заклади не бачать вашу анкету в списку. Ви можете відгукуватись на зміни.';
        box.classList.remove('swap');
      }, 160);
    };
    paint(turnOn); // миттєво і плавно, не чекаємо відповіді сервера
    const { error } = await sb.from('worker_details').update({ show_profile: turnOn }).eq('worker_id', session.user.id);
    if (error) { paint(!turnOn); throw error; }
    toast(turnOn ? 'Анкету видно закладам' : 'Анкету приховано');
  },
  diia: () => toast('Вхід та документи через Дію з’являться найближчим часом.'),
  exportPayments: () => downloadCsv('quick-shift-payments.csv', [['Дата', 'Виконавець', 'Навички', 'Сума', 'Квитанція'],
    ...lastUnlocks.map((x) => [new Date(x.created_at).toLocaleString('uk-UA', { timeZone: KYIV }), x.name, x.skills, x.amount, x.receipt])]),
  opendoc: async ({ path }) => {
    const { data, error } = await sb.storage.from('documents').createSignedUrl(path, 60);
    if (error) throw error;
    window.open(data.signedUrl, '_blank', 'noopener');
  },
  deldoc: async ({ id, path }) => {
    const { error } = await sb.from('documents').delete().eq('id', id);
    if (error) throw error;
    await sb.storage.from('documents').remove([path]);
    toast('Документ видалено');
    await route();
  },
  go({ to }) {
    const el = document.getElementById(to);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
    else pendingScroll = to;
  },
  copy: async ({ text }) => {
    try { await navigator.clipboard.writeText(text); toast('Скопійовано'); return; } catch { /* пробуємо запасний спосіб */ }
    try {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;opacity:0';
      document.body.appendChild(t); t.select();
      const ok = document.execCommand('copy'); t.remove();
      toast(ok ? 'Скопійовано' : 'Не вдалося скопіювати', !ok);
    } catch { toast('Не вдалося скопіювати', true); }
  },
  wfilter: ({ k, v }) => { wf[k] = k === 'verified' ? v === '1' : v; drawWorkers(); },
  reload: () => route(),
  paydone: () => { clearTimeout(payTimer); closePaySheet(); location.hash = payTarget; },
  tgcheck: async () => {
    const { data, error } = await sb.rpc('my_telegram_link');
    if (error) throw error;
    if (data.linked) { clearInterval(tgPoll); tgWaiting = false; tgSuccess(); return; }
    toast('Поки не бачимо підключення. У чаті з ботом натисніть «Start» і повторіть.', true);
  },
  tgoff: async () => { const { error } = await sb.rpc('unlink_telegram'); if (error) throw error; toast('Сповіщення вимкнено'); await route(); },
  scrollnext: () => { document.getElementById('how')?.scrollIntoView({ behavior: 'smooth' }); },
  logout: async () => { await sb.auth.signOut(); location.hash = '#/'; },
  apply: async ({ id }) => {
    const { error } = await sb.from('applications').insert({ shift_id: id, worker_id: session.user.id });
    if (error) throw error;
    toast('Відгук надіслано. Заклад його побачить.');
    await route();
  },
  checkin: async ({ id }) => { const { error } = await sb.from('applications').update({ checked_in_at: new Date().toISOString() }).eq('id', id); if (error) throw error; toast('Відмітили, що ви на місці. Гарної зміни!'); await route(); },
  checkout: async ({ id }) => { const { error } = await sb.from('applications').update({ checked_out_at: new Date().toISOString() }).eq('id', id); if (error) throw error; toast('Зміну завершено. Дякуємо!'); await route(); },
  appDone: ({ id }) => setApp(id, 'completed', 'Зміну позначено як відпрацьовану'),
  appNoShow: ({ id }) => setApp(id, 'no_show', 'Позначено: виконавець не вийшов'),
  withdraw: ({ id }) => setApp(id, 'withdrawn', 'Відгук скасовано'),
  acceptApp: ({ id }) => setApp(id, 'accepted', 'Відгук прийнято. Виконавець отримає сповіщення.'),
  rejectApp: ({ id }) => setApp(id, 'rejected', 'Відгук відхилено'),
  refundDecide: async ({ id, st }, el) => {
    const note = el.closest('.card').querySelector('.rn')?.value || null;
    const r = await sb.functions.invoke('refund-unlock', { body: { id, st, note } });
    let err = r.data?.error;
    if (!err && r.error) { try { err = (await r.error.context.json())?.error; } catch (_) { err = r.error.message; } }
    if (err) throw new Error(err);
    toast(st === 'approved' ? (r.data?.refunded ? 'Повернення схвалено. Банк повертає кошти на картку.' : 'Повернення схвалено (тестова оплата, кошти не списувались).') : 'Заявку відхилено');
    await route();
  },
  adfilter: ({ k, v }) => { adf[k] = v; document.querySelectorAll(`[data-action="adfilter"][data-k="${k}"]`).forEach((b) => b.classList.toggle('on', b.dataset.v === v)); ADRAW[k](); },
  auedit: ({ id }) => { const f = document.querySelector(`.au-card[data-uid="${id}"] .au-form`); if (f) f.hidden = !f.hidden; },
  audetail: async ({ id }) => {
    const box = document.querySelector(`.au-card[data-uid="${id}"] .au-detail`);
    if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }
    const { data, error } = await sb.rpc('admin_get_account', { p_id: id });
    if (error) throw error;
    box.innerHTML = accountDetail(data);
    box.hidden = false;
  },
  aublock: async ({ id }) => {
    const u = adminUsers.find((x) => x.id === id);
    if (!u) return;
    const name = u.role === 'venue' ? (u.venue_name || u.full_name) : u.full_name;
    if (u.blocked) {
      if (!confirm(`Розблокувати «${name || 'акаунт'}»?`)) return;
      const { error } = await sb.rpc('admin_set_block', { p_id: id, p_blocked: false });
      if (error) throw error;
      toast('Акаунт розблоковано');
    } else {
      const reason = prompt(`Заблокувати «${name || 'акаунт'}»?\n\nКористувача буде розлогінено, увійти він не зможе${u.role === 'venue' ? ', а відкриті зміни закладу скасуються' : ', а анкета зникне зі списку виконавців'}. Платежі й історія збережуться.\n\nПричина (необов’язково):`, '');
      if (reason === null) return;
      const { error } = await sb.rpc('admin_set_block', { p_id: id, p_blocked: true, p_reason: reason });
      if (error) throw error;
      toast('Акаунт заблоковано');
    }
    await route();
  },
  audel: async ({ id }) => {
    const u = adminUsers.find((x) => x.id === id);
    if (!u) return;
    if (u.has_finance) throw new Error('has_finance');
    const name = u.role === 'venue' ? (u.venue_name || u.full_name) : u.full_name;
    if (!confirm(`Видалити акаунт «${name || 'без імені'}» назавжди?\n\nРазом з ним зникнуть анкета, зміни, відгуки й документи. Дію не можна скасувати.`)) return;
    const { data, error } = await sb.rpc('admin_delete_account', { p_id: id });
    if (error) throw error;
    const paths = data?.paths || [];
    if (paths.length) await sb.storage.from('documents').remove(paths);
    toast('Акаунт видалено');
    await route();
  },
  shiftset: async ({ id, st }) => {
    const s = adminShifts.find((x) => x.id === id);
    if (st === 'cancelled' && !confirm(`Скасувати зміну «${s?.role || ''}» у «${s?.venue_name || ''}»?\n\nВиконавцям, які відгукнулись, прийде сповіщення.`)) return;
    const { error } = await sb.rpc('admin_set_shift_status', { p_id: id, p_status: st });
    if (error) throw error;
    toast('Статус зміни оновлено');
    await route();
  },
  shiftdel: async ({ id }) => {
    const s = adminShifts.find((x) => x.id === id);
    if (!confirm(`Видалити зміну «${s?.role || ''}» у «${s?.venue_name || ''}» назавжди?\n\nРазом із нею зникнуть відгуки виконавців. Дію не можна скасувати.`)) return;
    const { error } = await sb.rpc('admin_delete_shift', { p_id: id });
    if (error) throw error;
    toast('Зміну видалено');
    await route();
  },
  revdel: async ({ id }) => {
    if (!confirm('Видалити цей відгук? Рейтинг виконавця буде перераховано. Дію не можна скасувати.')) return;
    const { error } = await sb.rpc('admin_delete_review', { p_id: id });
    if (error) throw error;
    toast('Відгук видалено');
    await route();
  },
  exportUsers: () => downloadCsv(`akaunty-${ymd(new Date())}.csv`, [['Тип', 'Ім’я', 'Заклад', 'Телефон', 'Пошта', 'Реєстрація', 'Останній вхід', 'Перевірений', 'Заблоковано'],
    ...adminUsers.map((u) => [u.role === 'venue' ? 'Заклад' : 'Виконавець', u.full_name, u.venue_name, u.phone, u.email, u.created_at ? new Date(u.created_at).toLocaleString('uk-UA') : '', u.last_sign_in_at ? new Date(u.last_sign_in_at).toLocaleString('uk-UA') : '', u.role === 'worker' ? (u.verified ? 'так' : 'ні') : '', u.blocked ? 'так' : ''])]),
  exportPay: () => downloadCsv(`platezhi-${ymd(new Date())}.csv`, [['Дата', 'Квитанція', 'Заклад', 'Виконавець', 'Сума, грн', 'Спосіб', 'Останні 4 цифри', 'Повернення'],
    ...adminPay.unlocks.map((u) => [new Date(u.created_at).toLocaleString('uk-UA'), u.receipt, u.venue_name, u.worker_name, u.amount, PAY_METHODS[u.method] || u.method, u.last4, u.refund_status === 'approved' ? 'повернено' : u.refund_status === 'pending' ? 'очікує' : u.refund_status === 'rejected' ? 'відхилено' : ''])]),
  docDecide: async ({ id, st }) => {
    const { error } = await sb.rpc('admin_set_document_status', { p_doc: id, p_status: st });
    if (error) throw error;
    toast('Статус документа оновлено');
    await route();
  },
  closeShift: async ({ id }) => {
    const { error } = await sb.from('shifts').update({ status: 'filled' }).eq('id', id);
    if (error) throw error;
    toast('Зміну закрито');
    await route();
  },
  review: async ({ shift, subject }, el) => {
    const rating = Number(el.closest('.review').querySelector('select').value);
    const comment = el.closest('.review').querySelector('.rc')?.value.trim() || null;
    const { error } = await sb.from('reviews').insert({ shift_id: shift, author_id: session.user.id, subject_id: subject, rating, comment });
    if (error) throw error;
    toast('Дякуємо за оцінку');
    await route();
  },
};

const forms = {
  async support(fd) {
    const body = (fd.body || '').trim(); if (!body) return;
    const { error } = await sb.from('support_messages').insert({ user_id: session.user.id, body });
    if (error) throw error;
    toast('Надіслано'); await route();
  },
  async adminSupport(fd) {
    const body = (fd.body || '').trim(); if (!body) return;
    const { error } = await sb.from('support_messages').insert({ user_id: fd.user_id, from_admin: true, body });
    if (error) throw error;
    toast('Відповідь надіслано'); await route();
  },
  async adminNote(fd) {
    const { error } = await sb.rpc('admin_set_note', { p_id: fd.id, p_note: fd.note || '' });
    if (error) throw error;
    const u = adminUsers.find((x) => x.id === fd.id); if (u) u.has_note = !!fd.note.trim();
    toast('Нотатку збережено');
  },
  async adminMsg(fd) {
    const { error } = await sb.rpc('admin_broadcast', { p_audience: 'user', p_user: fd.id, p_text: fd.text });
    if (error) throw error;
    const ta = document.querySelector(`.au-card[data-uid="${fd.id}"] form[data-form="adminMsg"] textarea`); if (ta) ta.value = '';
    toast('Сповіщення надіслано');
  },
  async adminBroadcast(fd) {
    const { data: n, error: e1 } = await sb.rpc('admin_broadcast', { p_audience: fd.audience, p_user: null, p_text: fd.text, p_link: fd.link || null, p_dry: true });
    if (e1) throw e1;
    if (!n) throw new Error('Немає кому надсилати.');
    if (!confirm(`Надіслати сповіщення ${n} отримувачам?\n\n«${fd.text}»\n\nПовернути надіслане не можна.`)) return;
    const { data: sent, error } = await sb.rpc('admin_broadcast', { p_audience: fd.audience, p_user: null, p_text: fd.text, p_link: fd.link || null });
    if (error) throw error;
    const ta = document.getElementById('bc-text'); if (ta) { ta.value = ''; document.getElementById('bc-n').textContent = '0'; }
    toast(`Надіслано: ${sent}`);
  },
  async adminUser(fd) {
    const p = { full_name: fd.full_name, phone: fd.phone || '' };
    if (fd.role === 'venue') Object.assign(p, { venue_name: fd.venue_name, venue_type: fd.venue_type || '', venue_district: fd.venue_district || '', venue_address: fd.venue_address || '' });
    else Object.assign(p, { worker_district: fd.worker_district || '', verified: fd.verified === 'on', show_profile: fd.show_profile === 'on' });
    const { error } = await sb.rpc('admin_update_account', { p_id: fd.id, p });
    if (error) throw error;
    toast('Акаунт оновлено');
    await route();
  },
  async login(fd) {
    const { error } = await sb.auth.signInWithPassword({ email: fd.email.trim(), password: fd.password });
    if (error) throw error;
    location.hash = '#/';
  },
  async forgot(fd) {
    const email = fd.email.trim();
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/' });
    if (error) throw error;
    message('Перевірте пошту', `Якщо акаунт із поштою ${email} існує, ми надіслали лист із посиланням для нового пароля. Якщо листа немає, перевірте «Спам» і зачекайте кілька хвилин.`);
  },
  async reset(fd) {
    if (fd.password.length < 8) throw new Error('Пароль має містити щонайменше 8 символів.');
    if (fd.password !== fd.password2) throw new Error('Паролі не збігаються.');
    const { error } = await sb.auth.updateUser({ password: fd.password });
    if (error) throw error;
    recovery = false;
    toast('Пароль змінено');
    location.hash = '#/';
    await route();
  },
  async signup(fd) {
    if (fd.agree !== 'on') throw new Error('Підтвердьте вік і згоду з умовами та політикою конфіденційності.');
    if (fd.password.length < 8) throw new Error('Пароль має містити щонайменше 8 символів.');
    const { data, error } = await sb.auth.signUp({
      email: fd.email.trim(),
      password: fd.password,
      options: { emailRedirectTo: location.origin + '/', data: { role: fd.role, full_name: fd.full_name.trim(), phone: fd.phone.trim() } },
    });
    if (error) throw error;
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      // Supabase не надсилає лист, якщо пошта вже підтверджена, і мовчки «успішно» відповідає
      throw new Error('Ця пошта вже зареєстрована. Натисніть «Вхід» і введіть пароль.');
    }
    if (!data.session) message('Підтвердіть пошту', `Ми надіслали лист на ${fd.email.trim()}. Перейдіть за посиланням у ньому, а потім увійдіть. Якщо листа немає, перевірте «Спам» і «Промоакції» та зачекайте кілька хвилин.`);
    else location.hash = '#/';
  },
  async venue(fd) {
    const { error } = await sb.from('venues').insert({ owner_id: session.user.id, name: fd.name.trim(), venue_type: fd.venue_type, district: fd.district, address: fd.address.trim(), lat: fd.lat ? Number(fd.lat) : null, lng: fd.lng ? Number(fd.lng) : null });
    if (error) throw error;
    toast('Заклад збережено');
    await route();
  },
  async shift(fd) {
    const starts = kyivToDate(fd.date, fd.start);
    let ends = kyivToDate(fd.date, fd.end);
    if (ends <= starts) ends = new Date(ends.getTime() + 864e5);
    if (starts <= new Date()) throw new Error('Початок зміни має бути в майбутньому.');
    const { error } = await sb.from('shifts').insert({
      venue_id: fd.venue_id, role: fd.role, starts_at: starts.toISOString(), ends_at: ends.toISOString(),
      hourly_rate: Number(fd.rate), slots: Number(fd.slots), notes: fd.notes?.trim() || null,
    });
    if (error) throw error;
    toast('Зміну опубліковано');
    await route();
  },
  async unlock(fd) {
    if (fd.terms !== 'on') throw new Error('Підтвердьте згоду з умовами договору.');
    const pay = await sb.functions.invoke('create-unlock-payment', { body: { action: 'create', worker_id: fd.w, shift_id: fd.s || null } });
    const pj = pay.data || {};
    if (pj.already) { location.hash = `#/contact?w=${fd.w}`; return; }
    if (pj.live && pj.pageUrl) {
      openPaySheet(`<div class="ring" aria-hidden="true"></div><h2>Переходимо до оплати</h2><p class="muted">Відкриваємо захищену сторінку monobank…</p>`);
      location.href = pj.pageUrl;
      return;
    }
    if (pay.error || pj.error || pj.live) {
      let msg = pj.error;
      try { if (!msg && pay.error?.context) msg = (await pay.error.context.json())?.error; } catch (_) { /* ignore */ }
      throw new Error(msg || 'Не вдалося створити платіж. Спробуйте ще раз за хвилину.');
    }
    const l4 = null;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const label = PAY_METHODS[fd.method] || 'картку';
    openPaySheet(`<div class="ring" aria-hidden="true"></div><h2>Підтверджуємо оплату</h2><p class="muted">${esc(fd.method === 'card' ? 'Перевіряємо картку' : 'Підтвердіть платіж у ' + label)}</p>
      <ul class="steps"><li>Захищене з’єднання</li><li>Перевірка платежу</li><li>Відкриваємо контакт</li></ul><p class="muted small">Тестовий режим · кошти не списуються</p>`);
    const [res] = await Promise.all([
      sb.rpc('unlock_contact', { p_worker: fd.w, p_method: fd.method, p_last4: l4, p_shift: fd.s || null }),
      wait(calm ? 300 : 2300),
    ]);
    if (res.error) { closePaySheet(); throw res.error; }
    profile = { ...profile, venue_last4: l4 || profile.venue_last4 };
    payTarget = `#/contact?w=${fd.w}`;
    openPaySheet(`<div class="tg-check big"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-17"/></svg></div>
      <h2 class="rise">Контакт відкрито</h2><div class="amount rise">${money(UNLOCK_PRICE)}</div>
      <p class="muted rise">Телефон і Telegram виконавця вже на екрані.<br>Квитанція № ${esc(res.data?.receipt || '')} · ${esc(fd.method === 'card' ? 'картка' : label)}</p>
      <button class="btn rise" type="button" data-action="paydone">Переглянути контакт</button>`);
    clearTimeout(payTimer);
    payTimer = setTimeout(() => actions.paydone(), calm ? 1500 : 3600);
  },
  async refund(fd) {
    const { error } = await sb.rpc('request_refund', { p_unlock: fd.unlock, p_reason: fd.reason, p_comment: fd.comment || null });
    if (error) throw error;
    toast('Заявку прийнято. Відповімо протягом 3 робочих днів.');
    await route();
  },
  async doc(fd) {
    const f = fd.file;
    if (!f || !f.size) throw new Error('Оберіть файл.');
    if (f.size > 10 * 1024 * 1024) throw new Error('Файл більший за 10 МБ.');
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(f.type)) throw new Error('Дозволені файли: PDF, JPG або PNG.');
    const ext = f.type === 'application/pdf' ? 'pdf' : f.type === 'image/png' ? 'png' : 'jpg';
    const path = `${session.user.id}/${crypto.randomUUID()}.${ext}`;
    const up = await sb.storage.from('documents').upload(path, f, { contentType: f.type });
    if (up.error) throw up.error;
    const ins = await sb.from('documents').insert({ kind: fd.kind, file_name: f.name.slice(0, 120), file_path: path }).select('id').single();
    if (ins.error) { await sb.storage.from('documents').remove([path]); throw ins.error; }
    toast('Перевіряємо документ…');
    let res = null;
    try { const r = await sb.functions.invoke('verify-document', { body: { doc_id: ins.data.id } }); res = r.data; } catch (_) { /* лишається «на перевірці» */ }
    if (res?.status === 'rejected') toast(res.note || 'Документ не підійшов. Завантажте потрібний.', true);
    else if (res?.verdict === 'name_mismatch') toast('Документ завантажено, але ім’я не збігається з профілем. Його перевірить адміністратор.');
    else if (!res || res.verdict === 'unchecked' || res.error) toast('Документ завантажено. Автоматична перевірка зараз недоступна, його перевірить адміністратор.');
    else toast('Документ пройшов перевірку і передано на підтвердження адміністратору.');
    await route();
  },
  async profile(fd) {
    const uid = session.user.id;
    const a = await sb.from('profiles').update({ full_name: fd.full_name.trim(), phone: fd.phone.trim() }).eq('id', uid);
    if (a.error) throw a.error;
    const skills = fd.skills.split(',').map((x) => x.trim()).filter(Boolean);
    const b = await sb.from('worker_details').update({ skills, experience: fd.experience.trim() || null, district: fd.district || null }).eq('worker_id', uid);
    if (b.error) throw b.error;
    profile = { ...profile, full_name: fd.full_name.trim(), phone: fd.phone.trim() };
    renderNav();
    toast('Профіль збережено');
  },
};

document.addEventListener('focusin', (e) => { const t = e.target; if (t.matches?.('input[name="address"], input[name="venue_address"]')) attachAddress(t); });

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  el.disabled = true; el.classList.add('busy');
  try { await fn(el.dataset, el); } catch (err) { toast(human(err), true); } finally { el.disabled = false; el.classList.remove('busy'); }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset?.aq && ADRAW[t.dataset.aq]) { adq[t.dataset.aq] = t.value; ADRAW[t.dataset.aq](); return; }
  if (t.id === 'bc-text') { const n = document.getElementById('bc-n'); if (n) n.textContent = t.value.length; return; }
  if (t.matches?.('.cardfields input[name="card"]')) t.value = t.value.replace(/\D/g, '').slice(0, 19).replace(/(.{4})/g, '$1 ').trim();
  if (t.matches?.('.cardfields input[name="exp"]')) { const d = t.value.replace(/\D/g, '').slice(0, 4); t.value = d.length > 2 ? d.slice(0, 2) + '/' + d.slice(2) : d; }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches?.('[data-filter]')) { wf[t.dataset.filter] = t.value; drawWorkers(); }
});

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const btn = f.querySelector('[type="submit"]');
  if (btn) { btn.disabled = true; btn.classList.add('busy'); }
  try { await forms[f.dataset.form](Object.fromEntries(new FormData(f))); } catch (err) { toast(human(err), true); } finally { if (btn) { btn.disabled = false; btn.classList.remove('busy'); } }
});

window.addEventListener('scroll', () => { const e = document.querySelector('.scroll-hint'); if (e) { const o = Math.max(0, 1 - window.scrollY / (innerHeight * 0.28)); e.style.opacity = o; e.style.visibility = o ? 'visible' : 'hidden'; } }, { passive: true });
window.addEventListener('pageshow', (e) => { if (e.persisted) closePaySheet(); });
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });

sb.auth.onAuthStateChange((event, s) => {
  if (event === 'PASSWORD_RECOVERY') { recovery = true; session = s; setTimeout(route, 0); return; }
  if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') { session = s; return; }
  const sameUser = s?.user?.id && s.user.id === session?.user?.id;
  session = s;
  if (event === 'SIGNED_IN' && sameUser) return;
  if (!s) profile = null;
  setTimeout(route, 0);
});

