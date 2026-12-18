// Co-op Enrollment Fee and Policies - a real request: "Should also be
// able to move and reorder the policies just like moving classes on the
// schedule grid." Same grab-handle dragging as the grid's room rows and
// the Color Key (public/js/color-key-reorder.js); the new order saves as
// soon as the policy is dropped.
(function () {
  if (window.__policyReorderInstalled) return;
  window.__policyReorderInstalled = true;

  var dragging = null; // { row, list, start }

  function rowsIn(list) {
    return Array.prototype.slice.call(list.querySelectorAll('[data-policy-row]'));
  }
  function order(list) {
    return rowsIn(list).map(function (r) { return r.getAttribute('data-policy-row'); });
  }

  function rowBefore(list, y) {
    var rows = rowsIn(list).filter(function (r) { return r !== dragging.row; });
    for (var i = 0; i < rows.length; i += 1) {
      var rect = rows[i].getBoundingClientRect();
      if (y < rect.top + rect.height / 2) return rows[i];
    }
    return null;
  }

  function save(list) {
    fetch(list.getAttribute('data-reorder-url') || '/admin/coop-accounting/enrollment-fees/policies/reorder', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      body: JSON.stringify({ semesterId: list.getAttribute('data-semester-id'), ids: order(list) }),
    })
      .then(function (res) { if (!res.ok) throw new Error('save failed'); })
      .catch(function () { window.alert('Could not save the new order. Please reload the page and try again.'); });
  }

  document.addEventListener('pointerdown', function (e) {
    var handle = e.target.closest('.policy-drag-handle');
    if (!handle) return;
    var row = handle.closest('[data-policy-row]');
    var list = handle.closest('[data-policy-list]');
    if (!row || !list) return;
    e.preventDefault();
    dragging = { row: row, list: list, start: order(list).join(',') };
    handle.setPointerCapture(e.pointerId);
    row.classList.add('policy-row-dragging');
  });

  document.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var target = rowBefore(dragging.list, e.clientY);
    if (target) dragging.list.insertBefore(dragging.row, target);
    else dragging.list.appendChild(dragging.row);
  });

  function drop() {
    if (!dragging) return;
    var d = dragging;
    dragging = null;
    d.row.classList.remove('policy-row-dragging');
    if (order(d.list).join(',') !== d.start) save(d.list);
  }
  document.addEventListener('pointerup', drop);
  document.addEventListener('pointercancel', drop);
})();
