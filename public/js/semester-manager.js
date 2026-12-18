// Add/Edit Semester - clicking a semester's own title swaps in an inline
// edit row below it (title input + day checkboxes + Save/Cancel), rather
// than the list staying static. A real request: "clicking on the
// semester title you can edit the title and days checked, save."
(function () {
  document.addEventListener('click', function (e) {
    const toggleBtn = e.target.closest('[data-semester-edit-toggle]');
    if (toggleBtn) {
      const row = document.getElementById(toggleBtn.dataset.semesterEditToggle);
      if (row) row.hidden = !row.hidden;
      return;
    }
    const cancelBtn = e.target.closest('[data-semester-edit-cancel]');
    if (cancelBtn) {
      const row = document.getElementById(cancelBtn.dataset.semesterEditCancel);
      if (row) {
        row.hidden = true;
        const form = row.querySelector('form');
        if (form) form.reset();
      }
    }
  });

  // Unchecking a day that still has classes deletes those classes on
  // Save (utils/classSchedule.js deleteClassSchedule) - warn first, with
  // the count, through the sitewide confirm dialog (data-confirm).
  document.addEventListener('change', function (e) {
    const box = e.target.closest('[data-semester-edit-form] input[name="days"]');
    if (!box) return;
    const form = box.form;
    const lost = [];
    let total = 0;
    form.querySelectorAll('input[name="days"]').forEach(function (b) {
      const n = parseInt(b.dataset.classCount, 10) || 0;
      if (b.defaultChecked && !b.checked && n > 0) {
        lost.push(b.dataset.dayLabel + ' (' + n + ' class' + (n === 1 ? '' : 'es') + ')');
        total += n;
      }
    });
    if (total) {
      form.dataset.confirm = 'Removing ' + lost.join(', ') + ' from ' + form.dataset.semesterTitle + ' will permanently delete ' + (total === 1 ? 'that class' : 'those ' + total + ' classes') + ', with their teacher, assistant and student signups. This can\'t be undone.';
      form.dataset.confirmYesLabel = 'Yes, Remove';
    } else {
      delete form.dataset.confirm;
      delete form.dataset.confirmYesLabel;
    }
  });
})();
