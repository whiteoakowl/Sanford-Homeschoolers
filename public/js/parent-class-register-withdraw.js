// Parent Portal's class registration popup (views/parent-class-fragment.
// ejs) - a real request: "when clicking withdraw there is a pop up. It
// should say the same thing that we added when withdrawing from a class
// on the classroom dashboard page. Page should not refresh when withdraw
// happens. Stay on the class and change to the members name and register
// button." Same message, same window.confirmAction + fetch() pattern as
// public/js/classroom-dashboard-withdraw.js (routes/parent-portal.js's
// /parent/classes/:id/unregister route already returns JSON for a fetch
// caller - no new route needed) - this one swaps the row's own already-
// rendered-but-hidden [data-not-registered-state] control into view
// instead of removing a whole card, since the class itself stays open.
(function () {
  if (!window.confirmAction) return;

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-withdraw-btn]');
    if (!btn) return;
    const row = btn.closest('[data-child-row]');
    if (!row) return;

    window
      .confirmAction({
        message: "Are you sure you want to withdraw from this class? This action can't be reversed and a waitlisted student may take your spot.",
        icon: 'icon-trash',
        safe: false,
        yesLabel: 'Confirm',
        cancelLabel: 'Cancel',
      })
      .then((confirmed) => {
        if (!confirmed) return;
        btn.disabled = true;
        fetch(`/parent/classes/${row.dataset.classId}/unregister`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
            'X-Requested-With': 'fetch',
            'X-CSRF-Token': window.CSRF_TOKEN || '',
          },
          body: new URLSearchParams({ studentId: row.dataset.studentId || '', day: row.dataset.day || '' }),
        })
          .then(async (res) => {
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.error || 'Could not withdraw from this class.');
            }
            row.querySelectorAll('[data-registered-state]').forEach((el) => el.remove());
            const fallback = row.querySelector('[data-not-registered-state]');
            if (fallback) {
              // Removing the attribute (not just .hidden = false) is what
              // actually reveals it - see styles.css's own comment on the
              // [data-not-registered-state] selector for why the plain
              // hidden attribute alone doesn't work for the <form> case.
              fallback.removeAttribute('data-not-registered-state');
              fallback.hidden = false;
            }
          })
          .catch((err) => {
            btn.disabled = false;
            window.alert(err.message || 'Could not withdraw from this class.');
          });
      });
  });
})();

// A real request: "When registering for a class that page should not
// refresh at all. It should simply turn the register button into
// withdraw." Register posts with fetch(), then the row shows its
// Registered (or Waitlisted) badge and a Withdraw button in place. The
// Register form stays in the row, hidden, so Withdraw above can bring
// it back.
(function () {
  // A real request: trying a 2nd class in an hour already taken "will
  // give them a pop up warning" - the site's own popup (confirm-dialog.js,
  // OK only), falling back to a plain alert where it isn't on the page.
  function showWarning(message) {
    if (window.confirmAction) window.confirmAction({ message, icon: 'icon-info-circle', safe: true, yesLabel: 'OK', infoOnly: true });
    else window.alert(message);
  }
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-register-form]');
    if (!form) return;
    const row = form.closest('[data-child-row]');
    if (!row) return;
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    fetch(form.action, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'X-Requested-With': 'fetch',
        'X-CSRF-Token': window.CSRF_TOKEN || '',
      },
      body: new URLSearchParams(new FormData(form)),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not register for this class.');
        const waitlisted = data.status === 'waitlisted';
        const badge = document.createElement('span');
        badge.className = 'badge-pill' + (waitlisted ? '' : ' badge-pill-present');
        badge.setAttribute('data-registered-state', '');
        badge.textContent = waitlisted ? `Waitlisted (#${data.waitlistPosition})` : 'Registered';
        const nameEl = row.querySelector('.parent-class-child-name');
        if (nameEl) nameEl.appendChild(badge);

        let trailing;
        if (row.dataset.allowCancel === '1') {
          trailing = document.createElement('button');
          trailing.type = 'button';
          trailing.className = 'roster-action-btn roster-action-btn-danger parent-class-child-trailing';
          trailing.setAttribute('data-withdraw-btn', '');
          trailing.textContent = 'Withdraw';
        } else {
          trailing = document.createElement('span');
          trailing.className = 'hint parent-class-child-trailing';
          trailing.textContent = 'Cancellation not allowed for this class';
        }
        trailing.setAttribute('data-registered-state', '');
        form.before(trailing);

        if (btn) btn.disabled = false;
        form.setAttribute('data-not-registered-state', '');
        form.hidden = true;
      })
      .catch((err) => {
        if (btn) btn.disabled = false;
        showWarning(err.message || 'Could not register for this class.');
      });
  });
})();
