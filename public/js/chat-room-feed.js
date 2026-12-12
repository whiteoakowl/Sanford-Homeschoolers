// A real request: "add chat room where people can talk to each other in
// a live continuous feed." Progressive enhancement over the normal
// threaded Reply form (views/forums-thread.ejs) - without this script
// the page still works exactly like any other forum thread (reload per
// post); with it, messages from other people stream in via polling and
// your own message appears immediately with no reload. Same
// window.CSRF_TOKEN/X-CSRF-Token convention as events-detail-register.js.
(function () {
  var root = document.querySelector('[data-chat-room-feed]');
  if (!root) return;

  var threadId = root.getAttribute('data-thread-id');
  var list = root.querySelector('[data-chat-room-messages]');
  var form = root.querySelector('[data-chat-room-form]');
  var seenIds = {};
  var maxSeenId = 0;

  Array.prototype.forEach.call(list.querySelectorAll('[data-post-id]'), function (el) {
    var id = parseInt(el.getAttribute('data-post-id'), 10);
    seenIds[id] = true;
    if (id > maxSeenId) maxSeenId = id;
  });

  // The message list scrolls on its own (styles.css
  // .forum-chat-room-messages), like a texting app - open at the newest.
  function isNearBottom() {
    return list.scrollHeight - list.scrollTop - list.clientHeight < 120;
  }
  function scrollToBottom() {
    list.scrollTop = list.scrollHeight;
  }
  scrollToBottom();

  function lastDayKey() {
    var dated = list.querySelectorAll('[data-chat-day]');
    return dated.length ? dated[dated.length - 1].getAttribute('data-chat-day') : null;
  }

  // Each message arrives as ready-made HTML (routes/forums.js renders
  // views/partials/chat-room-message.ejs), with the day it belongs under -
  // a new day gets its own "Today" divider first.
  function appendMessage(p) {
    if (!p || seenIds[p.id]) return;
    seenIds[p.id] = true;
    if (p.id > maxSeenId) maxSeenId = p.id;
    if (!p.html) return;
    if (p.chatDayKey && p.chatDayKey !== lastDayKey()) {
      var divider = document.createElement('div');
      divider.className = 'chat-day-divider';
      divider.setAttribute('data-chat-day-divider', p.chatDayKey);
      var label = document.createElement('span');
      label.textContent = p.chatDayLabel || '';
      divider.appendChild(label);
      list.appendChild(divider);
    }
    var tmp = document.createElement('div');
    tmp.innerHTML = p.html;
    if (tmp.firstElementChild) list.appendChild(tmp.firstElementChild);
  }

  function minShownId() {
    var min = null;
    Array.prototype.forEach.call(list.querySelectorAll('[data-post-id].forum-post'), function (el) {
      var id = parseInt(el.getAttribute('data-post-id'), 10);
      if (min === null || id < min) min = id;
    });
    return min;
  }

  // Other people's reactions and votes on the messages already showing.
  function applyUpdates(updates, sinceId) {
    if (sinceId === null) return;
    Array.prototype.forEach.call(list.querySelectorAll('[data-chat-reactions]'), function (el) {
      var id = el.getAttribute('data-post-id');
      if (parseInt(id, 10) < sinceId) return;
      var u = updates[id];
      if (!u) {
        if (!el.hidden) { el.innerHTML = ''; el.hidden = true; }
        return;
      }
      if (el.outerHTML !== u.reactionsHtml) {
        var tmp = document.createElement('div');
        tmp.innerHTML = u.reactionsHtml;
        if (tmp.firstElementChild && tmp.firstElementChild.outerHTML !== el.outerHTML) el.replaceWith(tmp.firstElementChild);
      }
    });
    Object.keys(updates).forEach(function (id) {
      var html = updates[id].pollHtml;
      if (!html) return;
      var msg = list.querySelector('.forum-post[data-post-id="' + id + '"]');
      var current = msg && msg.querySelector('[data-chat-poll]');
      if (!current) return;
      var tmp = document.createElement('div');
      tmp.innerHTML = html;
      if (tmp.firstElementChild && tmp.firstElementChild.outerHTML !== current.outerHTML) current.replaceWith(tmp.firstElementChild);
    });
  }

  function poll() {
    // afterId: the thread view paginates (defaulting to the newest page),
    // so the page's own DOM never holds the thread's full history - only
    // ask the server for posts newer than the highest one already shown,
    // or every older post on an earlier page would look "unseen" on the
    // very first poll and get appended right back onto the bottom.
    var sinceId = minShownId();
    fetch('/forums/threads/' + threadId + '/feed.json?afterId=' + maxSeenId + (sinceId !== null ? '&sinceId=' + sinceId : ''), { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var wasNearBottom = isNearBottom();
        var before = maxSeenId;
        (data.posts || []).forEach(appendMessage);
        applyUpdates(data.updates || {}, sinceId);
        if (wasNearBottom && maxSeenId !== before) scrollToBottom();
      })
      .catch(function () {});
  }

  // A poll posted from the New Poll dialog (public/js/chat-extras.js).
  document.addEventListener('chat:posted', function (e) {
    appendMessage(e.detail);
    scrollToBottom();
  });

  var pollTimer = setInterval(poll, 4000);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      clearInterval(pollTimer);
    } else {
      poll();
      pollTimer = setInterval(poll, 4000);
    }
  });

  if (form) {
    // Enter sends, Shift+Enter starts a new line - like a texting app.
    // Capture phase, so it runs before the editor turns Enter into a new
    // paragraph.
    form.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      if (!e.target.closest || !e.target.closest('[data-forum-editable]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    }, true);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var editable = form.querySelector('[data-forum-editable]');
      var hidden = form.querySelector('[data-forum-body-input]');
      // The rich-text editor (public/js/forum-editor.js, TipTap) mounts
      // inside [data-forum-editable] and keeps itself on its own element.
      // Use it to read and clear the message: wiping the box's HTML used
      // to delete the editor too, so a second message couldn't be typed
      // until the page was reloaded.
      var pm = editable ? editable.querySelector('.ProseMirror') : null;
      var editor = pm && pm.editor ? pm.editor : null;
      var body = editor ? editor.getHTML() : editable ? editable.innerHTML : hidden ? hidden.value : '';
      var plainText = editable ? editable.textContent : '';
      if (!plainText || !plainText.trim()) return;

      fetch(form.action, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'X-CSRF-Token': window.CSRF_TOKEN || '',
        },
        body: 'body=' + encodeURIComponent(body),
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.post) {
            appendMessage(data.post);
            scrollToBottom();
            if (editor) editor.commands.clearContent(true);
            else if (editable) editable.innerHTML = '';
            if (hidden) hidden.value = '';
          } else if (data && data.error) {
            window.alert(data.error);
          }
        })
        .catch(function () {
          form.submit();
        });
    });
  }
})();
