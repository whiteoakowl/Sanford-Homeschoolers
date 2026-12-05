// Member profile > Admin Settings > Portals. Family School Management
// comes with the Parent portal (it isn't a role of its own), so in each
// family member's Portals list its checkbox and Parent's move together.
(function () {
  document.querySelectorAll('[data-portal-roles]').forEach(function (box) {
    var parentId = box.getAttribute('data-parent-role-id');
    if (!parentId) return;
    box.addEventListener('change', function (e) {
      var cb = e.target;
      if (cb.type !== 'checkbox') return;
      var partner = cb.value === 'family_school' ? parentId : cb.value === parentId ? 'family_school' : null;
      if (partner === null) return;
      var panel = cb.closest('[data-multi-select-panel]');
      if (!panel) return;
      panel.querySelectorAll('input[type="checkbox"]').forEach(function (other) {
        if (other.value === partner && other.checked !== cb.checked) {
          other.checked = cb.checked;
          other.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    });
  });
})();
