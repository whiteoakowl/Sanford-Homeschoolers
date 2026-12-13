// A real request: "Parent portal. Photos, when you click add photos it
// should say that you can only upload 20 at a time." Picking more than a
// file input's data-max-files shows that message right away and clears
// the choice, instead of failing after the upload.
(function () {
  document.addEventListener('change', function (e) {
    var input = e.target;
    if (!input.matches || !input.matches('input[type="file"][data-max-files]')) return;
    var max = parseInt(input.getAttribute('data-max-files'), 10);
    var form = input.form;
    var box = form && form.querySelector('[data-max-files-error]');
    var count = input.files ? input.files.length : 0;
    if (count > max) {
      var message = 'You can upload up to ' + max + ' photos at a time. You picked ' + count + '. Please choose ' + max + ' or fewer.';
      input.value = '';
      if (box) {
        box.textContent = message;
        box.hidden = false;
      } else {
        window.alert(message);
      }
    } else if (box) {
      box.hidden = true;
    }
  });
})();
