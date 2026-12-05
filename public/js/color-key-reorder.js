// Class schedule > Color Key popup. A real request: "Be able to change the
// order of the color key. Drag and drop like the class schedule grid."
// Same grab-handle dragging as the grid's room rows
// (public/js/room-row-reorder.js); the new order is saved with the
// popup's Save button through its hidden "order" field.
(function () {
  if (window.__colorKeyReorderInstalled) return;
  window.__colorKeyReorderInstalled = true;

  var dragging = null; // { row, list }

  function rowsIn(list) {
    return Array.prototype.slice.call(list.querySelectorAll('[data-color-key-row]'));
  }

  // The row the dragged one should go before: rows read left to right,
  // top to bottom (two columns on wide screens, one on phones).
  function rowBefore(list, x, y) {
    var rows = rowsIn(list).filter(function (r) { return r !== dragging.row; });
    for (var i = 0; i < rows.length; i += 1) {
      var rect = rows[i].getBoundingClientRect();
      if (y < rect.top) return rows[i];
      if (y <= rect.bottom && x < rect.left + rect.width / 2) return rows[i];
    }
    return null;
  }

  function saveOrder(list) {
    var form = list.closest('form');
    var field = form && form.querySelector('[data-color-key-order]');
    if (field) field.value = rowsIn(list).map(function (r) { return r.getAttribute('data-color-key-row'); }).join(',');
  }

  document.addEventListener('pointerdown', function (e) {
    var handle = e.target.closest('.color-key-drag-handle');
    if (!handle) return;
    var row = handle.closest('[data-color-key-row]');
    var list = handle.closest('[data-color-key-list]');
    if (!row || !list) return;
    e.preventDefault();
    dragging = { row: row, list: list };
    handle.setPointerCapture(e.pointerId);
    row.classList.add('color-key-row-dragging');
  });

  document.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var target = rowBefore(dragging.list, e.clientX, e.clientY);
    if (target) dragging.list.insertBefore(dragging.row, target);
    else dragging.list.appendChild(dragging.row);
  });

  function drop() {
    if (!dragging) return;
    dragging.row.classList.remove('color-key-row-dragging');
    saveOrder(dragging.list);
    dragging = null;
  }
  document.addEventListener('pointerup', drop);
  document.addEventListener('pointercancel', drop);
})();
