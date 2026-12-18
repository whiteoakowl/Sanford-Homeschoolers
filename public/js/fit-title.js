// Portal homepage greeting ("Hello, Sara"): on phones the title grows to
// fill the width of its row - a real request: "spaced out to fill the
// mobile title space". Desktop keeps the normal title size.
(function () {
  var MIN = 22;
  var MAX = 64;
  function availableWidth(parent) {
    var cs = window.getComputedStyle(parent);
    return parent.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
  }
  function fit(el) {
    el.style.fontSize = '';
    el.style.display = '';
    el.style.whiteSpace = '';
    if (!window.matchMedia('(max-width: 700px)').matches || !el.parentElement) return;
    var width = availableWidth(el.parentElement);
    if (!width) return;
    // Measure the text itself (inline-block hugs it), then size it.
    el.style.display = 'inline-block';
    el.style.whiteSpace = 'nowrap';
    var lo = MIN;
    var hi = MAX;
    for (var i = 0; i < 12; i++) {
      var mid = (lo + hi) / 2;
      el.style.fontSize = mid + 'px';
      if (el.offsetWidth <= width) lo = mid;
      else hi = mid;
    }
    el.style.fontSize = Math.floor(lo) + 'px';
    el.style.display = 'block';
  }
  function fitAll() {
    document.querySelectorAll('[data-fit-title]').forEach(fit);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitAll);
  else fitAll();
  window.addEventListener('resize', fitAll);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAll);
})();
