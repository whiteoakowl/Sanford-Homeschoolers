// Powers the click-a-class-card popup on Parent Portal's Classes grid:
// fetches that class's info + this family's register/cancel controls as
// an HTML fragment and shows it in a shared dialog, via the shared
// public/js/fragment-dialog.js helper - same pattern Co-op Admin's own
// Class Schedule grid uses for its View popup (public/js/class-schedule-
// view.js), just with no edit-unlock step since a parent never edits the
// class itself here. Register/Cancel inside the popup are plain form
// POSTs (no fetch plumbing) - each redirects back to this same grid
// with ?openClass=<id>, which reopens this popup below. A real request:
// "When you register for a class it should still stay on that class view.
// And show the withdraw button now."
(function () {
  const dialog = document.getElementById('parent-class-dialog');
  if (!dialog || !window.loadFragmentIntoDialog) return;

  function openClass(card) {
    const id = card.getAttribute('data-view-class');
    const day = card.getAttribute('data-view-class-day') || '';
    const url = `/parent/classes/${id}/fragment${day ? `?day=${encodeURIComponent(day)}` : ''}`;
    window.loadFragmentIntoDialog(dialog, url).catch(() => {
      window.location.href = `/parent/classes${day ? `?day=${encodeURIComponent(day)}` : ''}`;
    });
  }

  document.addEventListener('click', (e) => {
    const card = e.target.closest('[data-view-class]');
    if (!card) return;
    openClass(card);
  });

  // A real request: a "Classes Needing a Teacher or Assistant" list page
  // (views/parent-classes-needing-staff.ejs) links each row straight to
  // "so that they can easily sign up" - that page is a flat list, not
  // this grid, so there's nothing there to open a fragment dialog from
  // directly. Its own links instead land back here with ?openClass=<id>,
  // and this is what actually reacts to it: once the grid itself has
  // rendered, find that same class's card (already on the page, same
  // data-view-class attribute every other click goes through) and open
  // it exactly as if it had been clicked - one single code path for
  // "show me this class's registration controls," not a second one.
  const openClassId = new URLSearchParams(window.location.search).get('openClass');
  if (openClassId) {
    const card = document.querySelector(`[data-view-class="${CSS.escape(openClassId)}"]`);
    if (card) openClass(card);
  }
})();
