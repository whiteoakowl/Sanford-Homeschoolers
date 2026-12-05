// Family School Attendance calendar. A real request: "View a calendar
// and mark days student is present for school by clicking on the date
// and it highlights green." A later one: "When you click the red absent
// on the key to mark some days for absence it isn't allowing me to click
// anything red." The key's Present/Absent pills now pick what a click
// marks: with Absent picked, clicking a day turns it red; clicking a day
// that already shows the picked color clears it. Each click fetch()es
// the toggle endpoint (routes/parent-family-school.js) and recolors that
// one cell from the response - no page reload.
(function () {
  const calendar = document.querySelector('[data-fs-attendance-calendar]');
  if (!calendar) return;
  const toggleUrl = calendar.dataset.toggleUrl;
  let mode = 'present';

  document.querySelectorAll('[data-fs-attendance-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.fsAttendanceMode;
      document.querySelectorAll('[data-fs-attendance-mode]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-selected', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    });
  });

  calendar.addEventListener('click', async (e) => {
    const cell = e.target.closest('[data-fs-attendance-cell]');
    if (!cell || !calendar.contains(cell)) return;
    const date = cell.dataset.date;
    cell.classList.add('fs-attendance-day-saving');
    try {
      const res = await fetch(toggleUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
        body: new URLSearchParams({ date, status: mode }).toString(),
      });
      const data = await res.json();
      cell.classList.remove('fs-attendance-day-saving', 'fs-attendance-day-present', 'fs-attendance-day-absent', 'fs-attendance-day-unmarked');
      cell.classList.add('fs-attendance-day-' + (data.status || 'unmarked'));
    } catch (err) {
      cell.classList.remove('fs-attendance-day-saving');
    }
  });
})();
