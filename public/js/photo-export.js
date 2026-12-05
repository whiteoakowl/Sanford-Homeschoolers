// Photo album Export page (views/photos-export.ejs): Select all, and the
// Download Selected button's count - it stays off until a photo is checked.
(function () {
  var form = document.querySelector('[data-photo-export]');
  if (!form) return;
  var boxes = Array.prototype.slice.call(form.querySelectorAll('[data-export-photo]'));
  var all = form.querySelector('[data-export-select-all]');
  var button = form.querySelector('[data-export-selected]');
  var count = form.querySelector('[data-export-count]');
  function update() {
    var n = boxes.filter(function (b) { return b.checked; }).length;
    if (count) count.textContent = String(n);
    if (button) button.disabled = n === 0;
    if (all) {
      all.checked = n === boxes.length;
      all.indeterminate = n > 0 && n < boxes.length;
    }
  }
  boxes.forEach(function (b) { b.addEventListener('change', update); });
  if (all) {
    all.addEventListener('change', function () {
      boxes.forEach(function (b) { b.checked = all.checked; });
      update();
    });
  }
  update();
})();
