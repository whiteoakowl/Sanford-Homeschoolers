// Fits each on-screen member Schedule Card (views/partials/member-
// schedule-cards.ejs) to its column: a card is a fixed-size design, so on
// a narrow phone it is scaled down as a whole instead of being cut off,
// and on a wide screen it is shown up to 1.25x so its small print reads.
// Cards inside a closed family dropdown have no size until it opens, so
// they are fitted (and their text re-fitted by badge-autofit.js) on open.
(function () {
  function fit(root) {
    (root || document).querySelectorAll('.msc-fit').forEach(function (box) {
      var inner = box.querySelector('.msc-fit-inner');
      if (!inner || !box.clientWidth) return;
      var w = parseFloat(inner.style.width) || inner.offsetWidth;
      var h = parseFloat(inner.style.height) || inner.offsetHeight;
      var scale = Math.min(1.25, box.clientWidth / w);
      inner.style.transform = scale !== 1 ? 'scale(' + scale + ')' : '';
      box.style.height = Math.ceil(h * scale) + 'px';
    });
  }
  function refit(root) {
    if (window.runBadgeAutoFit) window.runBadgeAutoFit(root);
    fit(root);
  }
  // Cards swapped in later (Member Schedules' name grid) fit themselves too.
  window.refitScheduleCards = refit;
  document.addEventListener('toggle', function (e) {
    if (e.target && e.target.tagName === 'DETAILS' && e.target.open) refit(e.target);
  }, true);
  window.addEventListener('resize', function () { fit(document); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { fit(document); });
  else fit(document);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fit(document); });
})();
