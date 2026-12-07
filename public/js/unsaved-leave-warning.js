// A real request: "...back button to go back to the event calendar,
// warning that changes won't be saved." Any link marked data-leave-warning
// asks first when a [data-unsaved-form] on the page has had anything typed
// into it; the browser's own "Leave site?" prompt covers closing the tab
// or using the browser's Back button. Submitting the form never warns.
(function () {
  var form = document.querySelector('[data-unsaved-form]');
  if (!form) return;
  var dirty = false;
  var submitting = false;
  var markDirty = function () { dirty = true; };
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  form.addEventListener('submit', function () { submitting = true; });

  window.addEventListener('beforeunload', function (e) {
    if (!dirty || submitting) return;
    e.preventDefault();
    e.returnValue = '';
  });

  document.addEventListener('click', function (e) {
    var link = e.target.closest('a[data-leave-warning]');
    if (!link || !dirty) return;
    e.preventDefault();
    var go = function () { submitting = true; window.location.href = link.href; };
    var message = "Leave this page? Your changes won't be saved.";
    if (window.confirmAction) {
      window.confirmAction({ message: message, yesLabel: 'Leave Page', cancelLabel: 'Keep Editing', safe: false }).then(function (ok) { if (ok) go(); });
    } else if (window.confirm(message)) {
      go();
    }
  });
})();
