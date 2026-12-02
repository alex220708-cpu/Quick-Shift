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
})();
