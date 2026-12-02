/* Тема сайту: на комп'ютері за замовчуванням як у системі, на телефоні світла; вибір користувача зберігається і діє на всіх сторінках */
(function () {
  var KEY = 'qs-theme';
  var root = document.documentElement;
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* телефон: за замовчуванням світла тема, темну вмикають самі */
  var phone = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-width: 1100px)');
  function fallback() { return phone.matches ? 'light' : (mq.matches ? 'dark' : 'light'); }

  function saved() { try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch (e) { return null; } }
  function current() { return saved() || fallback(); }

  function paint(t) {
    root.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#121110' : '#F26A1B');
    var b = document.getElementById('theme');
    if (b) {
      b.setAttribute('aria-label', t === 'dark' ? 'Увімкнути світлу тему' : 'Увімкнути темну тему');
      b.title = t === 'dark' ? 'Світла тема' : 'Темна тема';
    }
  }

  /* плавна зміна: коло від кнопки, якщо браузер уміє; інакше м'яке перетікання кольорів */
  function swap(next, from) {
    if (calm.matches) { paint(next); return; }
    if (from && document.startViewTransition) {
      var r = from.getBoundingClientRect();
      var x = r.left + r.width / 2, y = r.top + r.height / 2;
      var end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      var vt = document.startViewTransition(function () { paint(next); });
      vt.ready.then(function () {
        root.animate(
          { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + end + 'px at ' + x + 'px ' + y + 'px)'] },
          { duration: 650, easing: 'cubic-bezier(.23,1,.32,1)', pseudoElement: '::view-transition-new(root)' }
        );
      }, function () {});
      return;
    }
    root.classList.add('theme-fade');
    paint(next);
    setTimeout(function () { root.classList.remove('theme-fade'); }, 500);
  }

  paint(current());

  document.addEventListener('DOMContentLoaded', function () {
    var b = document.getElementById('theme');
    if (!b) return;
    paint(current());
    b.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) {}
      swap(next, b);
    });
  });

  /* поки користувач не вибрав сам — іде за системною темою */
  var onSys = function () { if (!saved() && !phone.matches) swap(current(), null); };
  if (mq.addEventListener) mq.addEventListener('change', onSys); else if (mq.addListener) mq.addListener(onSys);

  /* вибір у іншій вкладці */
  window.addEventListener('storage', function (e) { if (e.key === KEY) paint(current()); });
})();
