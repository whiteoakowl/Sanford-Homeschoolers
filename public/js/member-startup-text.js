// Main Admin > Members > Member Startup (temporary, for launch): shows the
// login text every parent gets, then sends it in small batches
// (routes/main-admin-members.js /startup-text/*) with live progress.
(function () {
  const dialog = document.getElementById('member-startup-dialog');
  const openBtn = document.querySelector('[data-member-startup-open]');
  if (!dialog || !openBtn) return;
  const preview = dialog.querySelector('[data-member-startup-preview]');
  const count = dialog.querySelector('[data-member-startup-count]');
  const progress = dialog.querySelector('[data-member-startup-progress]');
  const list = dialog.querySelector('[data-member-startup-results]');
  const sendBtn = dialog.querySelector('[data-member-startup-send]');
  const closeBtn = dialog.querySelector('[data-member-startup-close]');
  const csrfMeta = document.querySelector('meta[name="csrf-token"]');

  async function post(url, data) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': csrfMeta ? csrfMeta.content : '', Accept: 'application/json' },
      body: new URLSearchParams(Object.assign({ _csrf: csrfMeta ? csrfMeta.content : '' }, data || {})).toString(),
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('Request failed (' + res.status + ')');
    return res.json();
  }

  openBtn.addEventListener('click', async () => {
    progress.hidden = true;
    list.hidden = true;
    list.innerHTML = '';
    sendBtn.disabled = false;
    sendBtn.hidden = false;
    preview.textContent = 'Loading…';
    count.textContent = '';
    dialog.showModal();
    try {
      const data = await post('/main-admin/members/startup-text/preview');
      preview.textContent = data.sample.replace('parent@example.com', "[parent's email]");
      count.textContent = data.total + ' parent login' + (data.total === 1 ? '' : 's') + ', ' + data.withPhone + ' with a phone number on file.';
      if (!data.withPhone) sendBtn.disabled = true;
    } catch (err) {
      preview.textContent = 'Could not load the message. Close and try again.';
      sendBtn.disabled = true;
    }
  });

  closeBtn.addEventListener('click', () => dialog.close());

  sendBtn.addEventListener('click', async () => {
    if (!window.confirm('Send the login text to every parent now?')) return;
    sendBtn.disabled = true;
    closeBtn.disabled = true;
    progress.hidden = false;
    list.hidden = false;
    let offset = 0;
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    try {
      for (;;) {
        const data = await post('/main-admin/members/startup-text/send', { offset: String(offset) });
        data.results.forEach((r) => {
          if (r.status === 'sent') sent += 1;
          else if (r.status === 'failed') failed += 1;
          else skipped += 1;
          if (r.status !== 'sent') {
            const li = document.createElement('li');
            li.textContent = r.name + ': ' + (r.status === 'failed' ? 'failed' : 'skipped') + (r.detail ? ' - ' + r.detail : '');
            list.appendChild(li);
          }
        });
        offset = data.nextOffset;
        progress.textContent = 'Sending… ' + Math.min(offset, data.total) + ' of ' + data.total;
        if (data.done) break;
      }
      progress.textContent = 'Done. Sent ' + sent + ', skipped ' + skipped + (failed ? ', failed ' + failed : '') + '.';
      sendBtn.hidden = true;
    } catch (err) {
      progress.textContent = 'Stopped after ' + offset + ' parents: ' + err.message + '. Sent ' + sent + ' so far. Sending again would re-text those parents.';
    }
    closeBtn.disabled = false;
  });
})();
