// Robot check for the public forms (utils/spamGuard.js): when the contact
// form or Request Membership is sent, adds how long the page was open.
// People take several seconds; robots send instantly or never run this
// script at all. Runs in the capture phase so the field is in place
// before public/js/background-save.js reads the form.
(function () {
  var started = Date.now();
  function guarded(form) {
    if (!form || form.tagName !== 'FORM') return false;
    if (form.hasAttribute('data-form-guard')) return true;
    var action = form.getAttribute('action') || '';
    return /\/contact\/send$/.test(action) || action === '/register';
  }
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!guarded(form)) return;
    var input = form.querySelector('input[name="_fg"]');
    if (!input) {
      input = document.createElement('input');
      input.type = 'hidden';
      input.name = '_fg';
      form.appendChild(input);
    }
    input.value = String(Date.now() - started);
  }, true);
})();
