// Teacher class page, Attendance tab: click a student's name for their
// info; tick students in the Email or Text column (or All) and use the
// column's Send button to message their parents. See
// routes/teacher-portal.js (/classes/:id/students/:id/info, /message).
(function () {
  var msgDialog = document.getElementById('class-message-dialog');
  if (!msgDialog) return;
  var classId = msgDialog.getAttribute('data-class-id');
  // Teacher Portal or Co-op Admin (views/partials/teacher-class-contact-dialogs.ejs).
  var base = msgDialog.getAttribute('data-contact-base') || '/teacher/classes/' + classId;
  var senderFields = msgDialog.querySelector('[data-message-sender-fields]');
  var infoDialog = document.getElementById('student-info-dialog');
  var form = msgDialog.querySelector('[data-class-message-form]');
  var errorBox = msgDialog.querySelector('[data-message-error]');
  var countBox = msgDialog.querySelector('[data-message-count]');
  var MAX_TEXT = 160;
  var channel = 'email';
  var picked = [];

  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return (m && m.content) || window.CSRF_TOKEN || '';
  }
  function boxes(ch) { return Array.prototype.slice.call(document.querySelectorAll('[data-contact-pick="' + ch + '"]')); }

  // Student info.
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-student-info]');
    if (!btn) return;
    var body = infoDialog.querySelector('[data-student-info-body]');
    body.innerHTML = '<p class="hint">Loading...</p>';
    infoDialog.showModal();
    fetch(base + '/students/' + btn.getAttribute('data-student-info') + '/info', { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(); return r.text(); })
      .then(function (html) { body.innerHTML = html; })
      .catch(function () { body.innerHTML = '<p class="alert alert-error">Couldn\'t load this student. Please try again.</p>'; });
  });

  // "All" ticks every row in that column; unticking a row clears it.
  document.addEventListener('change', function (e) {
    var all = e.target.closest('[data-contact-all]');
    if (all) {
      boxes(all.getAttribute('data-contact-all')).forEach(function (b) { b.checked = all.checked; });
      return;
    }
    var one = e.target.closest('[data-contact-pick]');
    if (one) {
      var ch = one.getAttribute('data-contact-pick');
      var allBox = document.querySelector('[data-contact-all="' + ch + '"]');
      if (allBox) allBox.checked = boxes(ch).every(function (b) { return b.checked; });
    }
  });

  function updateCount() {
    if (channel !== 'text') return;
    var n = form.body.value.length;
    countBox.textContent = n + ' / ' + MAX_TEXT + ' characters';
  }
  form.body.addEventListener('input', updateCount);

  document.addEventListener('click', function (e) {
    var send = e.target.closest('[data-contact-send]');
    if (!send) return;
    channel = send.getAttribute('data-contact-send');
    picked = boxes(channel).filter(function (b) { return b.checked; }).map(function (b) { return b.value; });
    if (!picked.length) {
      alert('Tick at least one student in the ' + (channel === 'text' ? 'Text' : 'Email') + ' column first, or tick All for the whole class.');
      return;
    }
    var everyone = picked.length === boxes(channel).length;
    msgDialog.querySelector('[data-message-title]').textContent = channel === 'text' ? 'Send Text' : 'Send Email';
    msgDialog.querySelector('[data-message-to]').textContent = 'To the parents of ' + (everyone ? 'the whole class (' + picked.length + ' students)' : picked.length + ' student' + (picked.length === 1 ? '' : 's')) + '.';
    msgDialog.querySelector('[data-message-subject-row]').hidden = channel === 'text';
    if (senderFields) senderFields.hidden = channel === 'text';
    form.body.maxLength = channel === 'text' ? MAX_TEXT : 10000;
    countBox.hidden = channel !== 'text';
    errorBox.hidden = true;
    updateCount();
    msgDialog.showModal();
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var params = new URLSearchParams();
    params.append('channel', channel);
    params.append('subject', form.subject.value);
    params.append('body', form.body.value);
    if (senderFields && channel === 'email') {
      ['fromEmail', 'replyTo', 'replyToOther'].forEach(function (name) {
        var el = form.elements[name];
        if (el) params.append(name, el.value);
      });
    }
    picked.forEach(function (id) { params.append('studentIds', id); });
    var btn = form.querySelector('[data-message-send]');
    btn.disabled = true;
    fetch(base + '/message', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'X-CSRF-Token': csrf() },
      body: params.toString(),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        btn.disabled = false;
        if (!data.ok) { errorBox.textContent = data.error || 'Couldn\'t send.'; errorBox.hidden = false; return; }
        msgDialog.close();
        form.reset();
        boxes(channel).forEach(function (b) { b.checked = false; });
        var allBox = document.querySelector('[data-contact-all="' + channel + '"]');
        if (allBox) allBox.checked = false;
        alert(data.message);
      })
      .catch(function () { btn.disabled = false; errorBox.textContent = 'Couldn\'t send. Please try again.'; errorBox.hidden = false; });
  });
})();
