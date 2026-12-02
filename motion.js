/* Дрібна анімація інтерфейсу: тряска форми при помилці, підрахунок чисел */
(function () {
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var app = document.getElementById('app');
  var toast = document.getElementById('toast');

  /* тост з помилкою: форма на екрані коротко труситься */
  if (toast) {
    new MutationObserver(function () {
      if (calm.matches || !/\bbad\b/.test(toast.className) || !/\bshow\b/.test(toast.className)) return;
      var f = document.querySelector('#app form, .sheet form');
      if (!f) return;
      f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
      setTimeout(function () { f.classList.remove('shake'); }, 480);
    }).observe(toast, { attributes: true, attributeFilter: ['class'] });
  }

  /* числа «набігають» до значення, коли потрапляють в екран */
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); count(e.target); } });
  }, { threshold: .4 }) : null;

  function count(el) {
    var m = el.textContent.match(/^(\D*?)(\d[\d\s]*\d|\d)(.*)$/);
    if (!m || calm.matches) return;
    var end = parseInt(m[2].replace(/\s/g, ''), 10), t0 = performance.now(), D = 900;
    if (!end) return;
    (function tick(t) {
      var p = Math.min(1, (t - t0) / D), v = Math.round(end * (1 - Math.pow(1 - p, 3)));
      el.textContent = m[1] + v.toLocaleString('uk-UA') + m[3];
      if (p < 1) requestAnimationFrame(tick); else el.textContent = m[1] + m[2] + m[3];
    })(t0);
  }

  function scan() {
    if (!io) return;
    app.querySelectorAll('.hw-sum:not([data-c])').forEach(function (el) { el.setAttribute('data-c', '1'); io.observe(el); });
  }
  if (app) { new MutationObserver(scan).observe(app, { childList: true }); scan(); }

  /* нижнє меню: плашка плавно їде на нову вкладку */
  var tabs = document.getElementById('tabs');
  if (tabs) {
    var prev = null, busy = false;
    var place = function () {
      if (busy) return;
      var on = tabs.querySelector('a.on');
      var old = tabs.querySelector('.tab-ind');
      if (!on) { prev = null; if (old) old.remove(); tabs.classList.remove('has-ind'); return; }
      busy = true;
      var ind = old || document.createElement('div');
      if (!old) { ind.className = 'tab-ind'; tabs.insertBefore(ind, tabs.firstChild); }
      tabs.classList.add('has-ind');
      var tr = tabs.getBoundingClientRect(), r = on.getBoundingClientRect();
      var to = { x: r.left - tr.left, w: r.width };
      if (!tr.width) { busy = false; return; }
      ind.style.left = '0px'; ind.style.width = to.w + 'px';
      var from = prev || to;
      if (!calm.matches && prev && (prev.x !== to.x || prev.w !== to.w)) {
        ind.animate([{ transform: 'translateX(' + from.x + 'px)', width: from.w + 'px' }, { transform: 'translateX(' + to.x + 'px)', width: to.w + 'px' }],
          { duration: 420, easing: 'cubic-bezier(.34,1.3,.5,1)', fill: 'both' });
      }
      ind.style.transform = 'translateX(' + to.x + 'px)';
      prev = to;
      setTimeout(function () { busy = false; }, 0);
    };
    new MutationObserver(function () { requestAnimationFrame(place); }).observe(tabs, { childList: true });
    window.addEventListener('resize', function () { prev = null; place(); });
    place();
  }
})();
