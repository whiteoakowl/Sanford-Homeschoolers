// A real request: "When deleting invoices, payments, adjustments and
// credits on any of these pages where they appear. Should not refresh the
// page when deleting. It should simply disappear."
//
// Any <form data-ajax-delete> (inside a table row) is sent with fetch()
// once the sitewide "are you sure?" popup (confirm-dialog.js) has been
// answered Yes, and its row fades out in place. Deleting an invoice also
// removes the payments recorded against it and changes the balance, so
// when the page marks parts of itself with data-ajax-sync="<id>", those
// parts are quietly swapped for fresh copies from the server afterwards,
// without moving the page.
(function () {
  function csrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.content : '';
  }

  function showError(message) {
    const box = document.getElementById('acct-ajax-error');
    if (box) {
      box.textContent = message;
      box.hidden = false;
    } else {
      window.alert(message);
    }
  }

  async function syncSections() {
    const parts = document.querySelectorAll('[data-ajax-sync]');
    if (parts.length === 0) return;
    try {
      const res = await fetch(window.location.href, { headers: { Accept: 'text/html' }, credentials: 'same-origin' });
      if (!res.ok) return;
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      parts.forEach((el) => {
        const fresh = doc.querySelector(`[data-ajax-sync="${el.dataset.ajaxSync}"]`);
        if (fresh) el.replaceWith(document.importNode(fresh, true));
      });
    } catch (err) {
      // The row is already gone; a stale total until the next visit is fine.
    }
  }

  document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-ajax-delete')) return;
    // Let confirm-dialog.js ask first; it re-submits once Yes is clicked.
    if (form.dataset.confirm && form.dataset.confirmed !== '1') return;
    e.preventDefault();
    delete form.dataset.confirmed;

    const row = form.closest('tr');
    const body = new URLSearchParams(new FormData(form));
    if (!body.has('_csrf')) body.append('_csrf', csrfToken());
    let res;
    try {
      res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
        body: body.toString(),
        credentials: 'same-origin',
      });
    } catch (err) {
      showError('Could not delete - check your connection and try again.');
      return;
    }
    if (!res.ok) {
      showError(res.status === 404 ? 'That item was already deleted.' : 'Could not delete that item.');
      if (res.status === 404 && row) row.remove();
      return;
    }
    if (row) {
      row.classList.add('ajax-row-removing');
      setTimeout(() => {
        const tbody = row.parentElement;
        row.remove();
        if (tbody && tbody.children.length === 0) {
          const empty = tbody.closest('[data-ajax-empty]');
          if (empty) empty.outerHTML = `<p class="roster-empty">${empty.dataset.ajaxEmpty}</p>`;
        }
        syncSections();
      }, 250);
    } else {
      syncSections();
    }
  });
})();
