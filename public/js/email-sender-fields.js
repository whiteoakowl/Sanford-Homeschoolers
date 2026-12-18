// Shows the "Other Reply-To Email" box when "Type another email..." is
// picked (views/partials/email-sender-fields.ejs).
(function () {
  function sync(select) {
    var form = select.closest('form') || document;
    var row = form.querySelector('[data-email-reply-to-other-row]');
    if (!row) return;
    var other = select.value === '__other';
    row.hidden = !other;
    var input = row.querySelector('[data-email-reply-to-other]');
    if (input) input.required = other;
  }
  document.addEventListener('change', function (e) {
    if (e.target.matches && e.target.matches('[data-email-reply-to]')) sync(e.target);
  });
  document.querySelectorAll('[data-email-reply-to]').forEach(sync);
})();
