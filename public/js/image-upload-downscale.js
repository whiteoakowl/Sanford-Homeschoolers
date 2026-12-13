// A real bug report: "I added a photo for the parent and each of the three
// kids. I clicked save and it said error and did not save any of the
// photos." The app runs as one Netlify Function, which rejects any request
// body over ~6MB before Express ever sees it - four full-size phone photos
// in one form blow straight past that, so the whole save failed. Every
// large JPEG/PNG/WebP picked in any file input is shrunk here (longest side
// 1600px, JPEG ~0.85) before the form is sent, and a submit that would
// still be too big is stopped with a clear message instead.
//
// Files that are still too big (videos, large PDFs) are uploaded straight
// to Storage first and swapped back in on the server - see
// utils/stagedMulter.js and routes/upload-staging.js.
(function () {
  if (window.__imageDownscaleInstalled) return;
  window.__imageDownscaleInstalled = true;

  const MAX_SIDE = 1600;
  const SHRINK_OVER_BYTES = 900 * 1024;
  // Netlify's ~6MB request limit counts the body after base64 encoding,
  // so about 4.4MB of real file bytes is the most one request can carry.
  const MAX_SUBMIT_BYTES = 4.3 * 1024 * 1024;
  const STAGE_FILES_OVER_BYTES = 512 * 1024;
  const STAGED_MARKER = 'SHSTAGED1\n';
  const SHRINKABLE = ['image/jpeg', 'image/png', 'image/webp'];
  const pending = new WeakMap();

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  async function shrink(file) {
    if (!SHRINKABLE.includes(file.type)) return file;
    const img = await loadImage(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && file.size <= SHRINK_OVER_BYTES) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    // PNGs keep transparency (logos etc.); everything else becomes JPEG.
    const outType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    if (outType === 'image/jpeg') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, outType, 0.85));
    if (!blob || blob.size >= file.size) return file;
    const name = outType === 'image/jpeg' ? file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg' : file.name;
    return new File([blob], name, { type: outType, lastModified: file.lastModified });
  }

  // Also used directly by fetch()-based uploaders that read input.files
  // themselves before this file's own change listener runs (the site
  // editor's Media Manager - public/js/site-editor/media.js).
  window.shrinkImageForUpload = (file) => shrink(file).catch(() => file);

  async function processInput(input) {
    const files = Array.from(input.files || []);
    if (!files.some((f) => SHRINKABLE.includes(f.type))) return;
    const out = [];
    for (const f of files) {
      try {
        out.push(await shrink(f));
      } catch (err) {
        out.push(f);
      }
    }
    try {
      const dt = new DataTransfer();
      out.forEach((f) => dt.items.add(f));
      input.files = dt.files;
    } catch (err) {
      // Very old browsers can't replace input.files - the original files
      // still upload, and the size check below still applies.
    }
  }

  document.addEventListener('change', (e) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.files || !input.files.length) return;
    const job = processInput(input);
    const form = input.form;
    if (form) {
      const jobs = pending.get(form) || new Set();
      jobs.add(job);
      pending.set(form, jobs);
      job.finally(() => jobs.delete(job));
    }
  });

  function totalFileBytes(form) {
    let total = 0;
    form.querySelectorAll('input[type="file"]').forEach((input) => {
      Array.from(input.files || []).forEach((f) => { total += f.size; });
    });
    return total;
  }

  function resubmit(form, submitter) {
    if (typeof form.requestSubmit === 'function') form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
    else form.submit();
  }

  async function stageOne(file) {
    const res = await fetch('/uploads/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      credentials: 'same-origin',
      body: JSON.stringify({ name: file.name, type: file.type, size: file.size }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.uploadUrl) {
      const err = new Error(data.error || 'staging unavailable');
      err.unavailable = res.status === 501 || res.status === 404;
      throw err;
    }
    const put = await fetch(data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
    if (!put.ok) throw new Error('The file could not be uploaded. Please try again.');
    return new File([STAGED_MARKER + data.key], file.name, { type: file.type || 'application/octet-stream', lastModified: file.lastModified });
  }

  // Big files go straight to Storage first (see utils/stagedMulter.js) and
  // the form then carries only a tiny placeholder for each.
  async function stageLargeFiles(form) {
    const inputs = Array.from(form.querySelectorAll('input[type="file"]')).filter((i) => i.files && i.files.length && !i.disabled);
    for (const input of inputs) {
      const out = [];
      for (const f of Array.from(input.files)) out.push(f.size > STAGE_FILES_OVER_BYTES ? await stageOne(f) : f);
      const dt = new DataTransfer();
      out.forEach((f) => dt.items.add(f));
      input.files = dt.files;
    }
  }

  function setBusy(form, busy) {
    form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])').forEach((b) => {
      if (busy) { b.dataset.stagingWasDisabled = b.disabled ? '1' : ''; b.disabled = true; }
      else { b.disabled = b.dataset.stagingWasDisabled === '1'; }
    });
    form.classList.toggle('is-uploading', busy);
  }

  const staging = new WeakSet();

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const submitter = e.submitter || null;
    const jobs = pending.get(form);
    if (jobs && jobs.size > 0) {
      e.preventDefault();
      e.stopImmediatePropagation();
      Promise.allSettled(Array.from(jobs)).then(() => resubmit(form, submitter));
      return;
    }
    if (staging.has(form)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (totalFileBytes(form) > MAX_SUBMIT_BYTES) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (typeof DataTransfer === 'undefined' || typeof fetch === 'undefined') {
        window.alert('These files are too large to save together. Please save a few at a time, or use smaller files.');
        return;
      }
      staging.add(form);
      setBusy(form, true);
      stageLargeFiles(form)
        .then(() => {
          staging.delete(form);
          setBusy(form, false);
          if (totalFileBytes(form) > MAX_SUBMIT_BYTES) throw new Error('These files are too large to save together. Please save a few at a time.');
          resubmit(form, submitter);
        })
        .catch((err) => {
          staging.delete(form);
          setBusy(form, false);
          window.alert(err.unavailable
            ? 'These files are too large to save together (over about 4MB in total). Please save a few at a time, or use smaller files.'
            : (err.message || 'The upload failed. Please try again.'));
        });
    }
  }, true);
})();
