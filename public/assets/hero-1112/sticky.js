(function () {
  var root = document.documentElement, on = null;
  function check() {
    var show = (window.scrollY || window.pageYOffset || 0) > window.innerHeight * 0.6;
    var f = document.getElementById('request-form'), r = f && f.getBoundingClientRect();
    if (r && r.top < window.innerHeight && r.bottom > 0) show = false; // the bar would cover the form it points to
    if (show !== on) { on = show; root.classList.toggle('ix-cta-on', show); }
  }
  window.addEventListener('scroll', check, { passive: true });
  window.addEventListener('resize', check);
  check();
})();
