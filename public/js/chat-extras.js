// Emoji and polls on chat pages (views/forums-thread.ejs) - a real request:
// "The live chat groups should look like this and should have the options
// for polls and emoji. Chat groups should also have polls and emojis."
//
// - The one emoji picker (partials/chat-emoji-picker.ejs) either reacts to
//   a message (the smiley-plus button) or puts an emoji in the message
//   being typed (the Emoji chip / the smiley in the message box).
// - Tapping a reaction pill adds or takes back that same reaction.
// - Tapping a poll choice votes right away (the Vote button is only for
//   when this script doesn't run).
// - Poll opens the New Poll dialog; in a live chat room the poll posts
//   without a page reload and is handed to chat-room-feed.js through a
//   'chat:posted' event.
// Everything uses event delegation, so messages that arrive live work too.
(function () {
  var page = document.querySelector('[data-chat-page]');
  if (!page) return;
  document.documentElement.classList.add('chat-js');

  var threadId = page.getAttribute('data-thread-id');
  var portalQuery = page.getAttribute('data-portal-query') || '';
  var picker = document.querySelector('[data-chat-emoji-picker]');
  var pickerMode = null; // { kind: 'react', postId } or { kind: 'insert', form }

  function post(url, params) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'X-CSRF-Token': window.CSRF_TOKEN || '',
      },
      body: params.toString(),
    }).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok || (data && data.ok === false)) throw new Error((data && data.error) || 'Something went wrong. Please try again.');
        return data;
      });
    });
  }

  function replaceWithHtml(el, html) {
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var fresh = tmp.firstElementChild;
    if (fresh && el) el.replaceWith(fresh);
    return fresh;
  }

  function showError(message) {
    window.alert(message);
  }

  // ---- Emoji picker -------------------------------------------------
  function closePicker() {
    if (!picker) return;
    picker.hidden = true;
    pickerMode = null;
    document.documentElement.classList.remove('chat-picker-open');
  }

  function openPicker(anchor, mode) {
    if (!picker) return;
    if (!picker.hidden && pickerMode && pickerMode.anchor === anchor) return closePicker();
    mode.anchor = anchor;
    pickerMode = mode;
    picker.hidden = false;
    document.documentElement.classList.add('chat-picker-open');
    // Phones get it as a sheet along the bottom (CSS); wider screens get it
    // next to the button that opened it, kept on screen.
    if (window.matchMedia('(max-width: 640px)').matches) {
      picker.style.left = '';
      picker.style.top = '';
      return;
    }
    var rect = anchor.getBoundingClientRect();
    var width = picker.offsetWidth;
    var height = picker.offsetHeight;
    var left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
    var top = rect.top - height - 8;
    if (top < 8) top = Math.min(rect.bottom + 8, window.innerHeight - height - 8);
    picker.style.left = left + window.scrollX + 'px';
    picker.style.top = top + window.scrollY + 'px';
  }

  function editorFor(form) {
    var pm = form && form.querySelector('[data-forum-editable] .ProseMirror');
    return pm && pm.editor ? pm.editor : null;
  }

  function react(postId, emoji) {
    var params = new URLSearchParams();
    params.set('emoji', emoji);
    post('/forums/threads/' + threadId + '/posts/' + postId + '/react' + portalQuery, params)
      .then(function (data) {
        var current = page.querySelector('[data-chat-reactions][data-post-id="' + postId + '"]');
        replaceWithHtml(current, data.reactionsHtml);
      })
      .catch(function (err) { showError(err.message); });
  }

  document.addEventListener('click', function (e) {
    var target = e.target;
    var reactOpen = target.closest('[data-chat-react-open]');
    if (reactOpen) {
      e.preventDefault();
      openPicker(reactOpen, { kind: 'react', postId: reactOpen.getAttribute('data-post-id') });
      return;
    }
    var insertOpen = target.closest('[data-chat-emoji-open]');
    if (insertOpen) {
      e.preventDefault();
      openPicker(insertOpen, { kind: 'insert', form: insertOpen.closest('form') });
      return;
    }
    var emojiBtn = target.closest('[data-chat-emoji-picker] [data-emoji]');
    if (emojiBtn && pickerMode) {
      var emoji = emojiBtn.getAttribute('data-emoji');
      var mode = pickerMode;
      closePicker();
      if (mode.kind === 'react') {
        react(mode.postId, emoji);
      } else {
        var editor = editorFor(mode.form);
        if (editor) editor.chain().focus().insertContent(emoji).run();
      }
      return;
    }
    var pill = target.closest('[data-react-emoji]');
    if (pill && !pill.disabled) {
      var holder = pill.closest('[data-chat-reactions]');
      react(holder.getAttribute('data-post-id'), pill.getAttribute('data-react-emoji'));
      return;
    }
    if (picker && !picker.hidden && !target.closest('[data-chat-emoji-picker]')) closePicker();

    var formatToggle = target.closest('[data-chat-format-toggle]');
    if (formatToggle) {
      var panel = formatToggle.closest('form').querySelector('[data-chat-format]');
      panel.hidden = !panel.hidden;
      formatToggle.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
      formatToggle.classList.toggle('chat-chip-on', !panel.hidden);
      return;
    }

    if (target.closest('[data-chat-poll-open]')) {
      var dialog = document.querySelector('[data-chat-poll-dialog]');
      if (dialog) {
        dialog.querySelector('[data-chat-poll-error]').hidden = true;
        dialog.showModal();
        var first = dialog.querySelector('input[name="question"]');
        if (first) first.focus();
      }
      return;
    }

    if (target.closest('[data-chat-poll-add-choice]')) {
      var choices = document.querySelector('[data-chat-poll-choices]');
      var max = parseInt(choices.getAttribute('data-max'), 10) || 10;
      var count = choices.querySelectorAll('input[name="options"]').length;
      if (count >= max) return;
      var label = document.createElement('label');
      label.className = 'form-label';
      label.appendChild(document.createTextNode('Choice ' + (count + 1) + ' '));
      var input = document.createElement('input');
      input.type = 'text';
      input.name = 'options';
      input.maxLength = 200;
      input.placeholder = 'Optional';
      label.appendChild(input);
      choices.appendChild(label);
      input.focus();
      if (count + 1 >= max) target.closest('[data-chat-poll-add-choice]').hidden = true;
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && picker && !picker.hidden) closePicker();
  });

  // ---- Voting -------------------------------------------------------
  document.addEventListener('change', function (e) {
    var input = e.target;
    if (!input.matches('[data-chat-poll-form] input[name="optionIds"]')) return;
    var form = input.closest('form');
    var params = new URLSearchParams();
    Array.prototype.forEach.call(form.querySelectorAll('input[name="optionIds"]:checked'), function (box) {
      params.append('optionIds', box.value);
    });
    post(form.getAttribute('action'), params)
      .then(function (data) { replaceWithHtml(form.closest('[data-chat-poll]'), data.pollHtml); })
      .catch(function (err) { showError(err.message); });
  });

  // ---- New poll -----------------------------------------------------
  var pollForm = document.querySelector('[data-chat-poll-create]');
  if (pollForm && page.hasAttribute('data-chat-room-feed')) {
    pollForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var errorBox = pollForm.querySelector('[data-chat-poll-error]');
      errorBox.hidden = true;
      post(pollForm.getAttribute('action'), new URLSearchParams(new FormData(pollForm)))
        .then(function (data) {
          pollForm.reset();
          pollForm.closest('dialog').close();
          document.dispatchEvent(new CustomEvent('chat:posted', { detail: data.post }));
        })
        .catch(function (err) {
          errorBox.textContent = err.message;
          errorBox.hidden = false;
        });
    });
  }
})();
