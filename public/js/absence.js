(function () {
  const form = document.getElementById('absence-form');
  if (!form) return;

  const resultDialog = document.getElementById('result-dialog');
  if (resultDialog) {
    resultDialog.showModal();
    const goHome = resultDialog.dataset.redirectHome === '1';
    resultDialog.querySelector('.alert-popup-ok').addEventListener('click', () => {
      if (goHome) {
        window.fullscreenNavigate('/kiosk');
      } else {
        resultDialog.close();
      }
    });
    if (goHome) {
      setTimeout(() => { window.fullscreenNavigate('/kiosk'); }, 4000);
    }
  }

  const parentSelect = document.getElementById('parentId');
  const groups = document.querySelectorAll('.absence-children-group');
  const requiredMsg = document.getElementById('student-required-msg');
  const selectAllBtn = document.getElementById('select-all-btn');

  function showGroupForParent() {
    groups.forEach((g) => {
      g.hidden = g.dataset.parentId !== parentSelect.value;
    });
    if (requiredMsg) requiredMsg.hidden = true;
    if (selectAllBtn) {
      selectAllBtn.hidden = !parentSelect.value;
      selectAllBtn.textContent = 'Select All';
    }
  }

  if (parentSelect) {
    parentSelect.addEventListener('change', showGroupForParent);
  }

  if (selectAllBtn) {
    selectAllBtn.addEventListener('click', () => {
      const visibleGroup = document.querySelector('.absence-children-group:not([hidden])');
      if (!visibleGroup) return;
      const boxes = visibleGroup.querySelectorAll('input[type="checkbox"]');
      const allChecked = [...boxes].every((b) => b.checked);
      boxes.forEach((b) => { b.checked = !allChecked; });
      selectAllBtn.textContent = allChecked ? 'Select All' : 'Deselect All';
      if (requiredMsg) requiredMsg.hidden = true;
    });
  }

  // More than one Class Date: each added row is another sessionDate
  // input; the first row stays and can't be removed.
  const datesBox = document.getElementById('absence-dates');
  const addDateBtn = document.getElementById('absence-add-date');
  const MAX_DATES = 10;
  function dateRows() {
    return datesBox ? Array.from(datesBox.querySelectorAll('.absence-date-row')) : [];
  }
  function syncDateRows() {
    const rows = dateRows();
    rows.forEach((row, i) => {
      row.querySelector('input').setAttribute('aria-label', 'Class date ' + (i + 1));
    });
    if (addDateBtn) addDateBtn.hidden = rows.length >= MAX_DATES;
  }
  if (datesBox && addDateBtn) {
    addDateBtn.addEventListener('click', () => {
      const rows = dateRows();
      const row = rows[rows.length - 1].cloneNode(true);
      const input = row.querySelector('input');
      input.removeAttribute('id');
      input.removeAttribute('required');
      input.value = '';
      datesBox.insertBefore(row, addDateBtn);
      syncDateRows();
      input.focus();
    });
    datesBox.addEventListener('click', (e) => {
      const btn = e.target.closest('.absence-date-remove');
      if (!btn) return;
      btn.closest('.absence-date-row').remove();
      syncDateRows();
    });
    syncDateRows();
  }

  form.addEventListener('submit', (e) => {
    const visibleGroup = document.querySelector('.absence-children-group:not([hidden])');
    const checked = visibleGroup ? visibleGroup.querySelectorAll('input[type="checkbox"]:checked') : [];
    if (!visibleGroup || checked.length === 0) {
      e.preventDefault();
      if (requiredMsg) requiredMsg.hidden = false;
    }
  });
})();
