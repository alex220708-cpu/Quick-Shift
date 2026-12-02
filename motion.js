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

  /* нижнє меню: плашка плавно їде на нову вкладку (вузол плашки переживає перемальовування меню) */
  var tabs = document.getElementById('tabs');
  if (tabs) {
    var ind = document.createElement('div'); ind.className = 'tab-ind';
    var prev = null;
    var place = function () {
      var on = tabs.querySelector('a.on');
      if (!on) { prev = null; if (ind.parentNode) ind.remove(); tabs.classList.remove('has-ind'); return; }
      var tr = tabs.getBoundingClientRect(), r = on.getBoundingClientRect();
      if (!tr.width) return;
      tabs.querySelectorAll('.tab-ind').forEach(function (x) { if (x !== ind) x.remove(); });
      if (ind.parentNode !== tabs) tabs.insertBefore(ind, tabs.firstChild);
      tabs.classList.add('has-ind');
      var to = { x: r.left - tr.left, w: r.width };
      ind.style.width = to.w + 'px';
      ind.style.transform = 'translateX(' + to.x + 'px)';
      if (!calm.matches && prev && (prev.x !== to.x || prev.w !== to.w)) {
        ind.animate([{ transform: 'translateX(' + prev.x + 'px)', width: prev.w + 'px' }, { transform: 'translateX(' + to.x + 'px)', width: to.w + 'px' }],
          { duration: 420, easing: 'cubic-bezier(.34,1.3,.5,1)' });
      }
      prev = to;
    };
    new MutationObserver(function (list) {
      if (list.every(function (m) { return m.target === tabs && [].every.call(m.addedNodes, function (n) { return n === ind; }) && !m.removedNodes.length; })) return;
      place();
    }).observe(tabs, { childList: true });
    window.addEventListener('resize', function () { prev = null; place(); });
    place();
  }
})();
