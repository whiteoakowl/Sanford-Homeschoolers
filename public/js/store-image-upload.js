// Main Admin > Store > Edit Product > Image. A real request: "When
// uploading photos for products it should appear automatically like
// pictures do on classes." Picking a photo shows it right away (a local
// preview, same as public/js/class-image-preview.js) and uploads it on
// its own - no Upload button. The upload runs in the background (fetch)
// so anything typed but not yet saved in Details isn't lost to a page
// reload. The route still answers with a redirect (for the no-script
// Upload button), so its ?notice= / ?error= tells how it went.
(function () {
  var form = document.querySelector('[data-store-image-form]');
  if (!form) return;
  var input = form.querySelector('[data-store-image-input]');
  var preview = document.querySelector('[data-store-image-preview]');
  var status = document.querySelector('[data-store-image-status]');
  var meta = document.querySelector('meta[name="csrf-token"]');
  var savedSrc = preview ? preview.getAttribute('src') : '';

  function say(text, isError) {
    if (!status) return;
    status.textContent = text;
    status.hidden = false;
    status.style.color = isError ? 'var(--danger, #b42318)' : '';
  }

  function failed(message) {
    say(message || 'Upload failed. Please try again.', true);
    if (preview) {
      if (savedSrc) preview.src = savedSrc;
      else preview.style.display = 'none';
    }
    input.value = '';
  }

  input.addEventListener('change', function () {
    var file = input.files && input.files[0];
    if (!file) return;
    if (preview) {
      preview.src = URL.createObjectURL(file);
      preview.style.display = 'block';
    }
    say('Uploading…', false);
    var headers = {};
    if (meta) headers['X-CSRF-Token'] = meta.getAttribute('content');
    fetch(form.getAttribute('action'), { method: 'POST', body: new FormData(form), headers: headers, credentials: 'same-origin' })
      .then(function (res) {
        var params = new URL(res.url, location.href).searchParams;
        if (!res.ok || params.get('error')) return failed(params.get('error'));
        say(params.get('notice') || 'Image updated.', false);
        savedSrc = preview ? preview.src : '';
        input.value = '';
      })
      .catch(function () {
        failed();
      });
  });
})();
