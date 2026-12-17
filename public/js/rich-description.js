// A real request: "Description box should be like creating a real
// document. Formatting titles, paragraphs, sections, click expand to edit
// in more realistic document editing" - for every Description box on the
// site. Rather than rewrite ~40 forms, this finds each plain
// <textarea name="description"> once it is on screen and puts the shared
// document editor (public/js/forum-editor.js, TipTap) in front of it:
//   - the textarea stays in the form, hidden, and is still what gets
//     submitted (the editor writes its HTML into it on every change);
//   - anything a page's own script writes into the textarea (edit dialogs
//     that fill themselves from a row's data, form resets, a background
//     save refreshing the page) is loaded back into the editor;
//   - Expand opens the full-page "sheet of paper" view.
// Opt out with data-plain-text on the textarea (short one-line fields such
// as an invoice line's description). utils/richText.js shows the saved
// HTML on the pages that display these descriptions.
(function () {
  'use strict';

  var SELECTOR = 'textarea[name="description"]:not([data-plain-text]):not([disabled]):not([readonly])';
  var proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  var toolbarHtml = null;
  var toolbarPromise = null;
  var editorPromise = null;

  function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function looksLikeHtml(v) {
    return /^\s*<(p|h[1-6]|ul|ol|div|blockquote|table|hr|pre|img|iframe)[\s>/]/i.test(v || '');
  }

  function toEditorHtml(v) {
    v = String(v || '');
    if (!v.trim()) return '';
    if (looksLikeHtml(v)) return v;
    return v.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/).map(function (p) {
      return '<p>' + escapeHtml(p).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  function loadToolbar() {
    if (!toolbarPromise) {
      var url = '/editor/toolbar' + (document.getElementById('icon-maximize') ? '' : '?sprite=1');
      toolbarPromise = fetch(url, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (html) {
          var tpl = document.createElement('template');
          tpl.innerHTML = html;
          var sprite = tpl.content.querySelector('svg[style*="display:none"], svg[style*="display: none"]');
          if (sprite && !document.getElementById('icon-maximize')) document.body.appendChild(sprite);
          var bar = tpl.content.querySelector('.forum-editor-toolbar');
          toolbarHtml = bar ? bar.outerHTML : '';
          return toolbarHtml;
        })
        .catch(function () { toolbarHtml = ''; return ''; });
    }
    return toolbarPromise;
  }

  function loadEditor() {
    if (window.ForumEditor) return Promise.resolve(window.ForumEditor);
    if (!editorPromise) {
      editorPromise = new Promise(function (resolve) {
        document.addEventListener('forum-editor:ready', function () { resolve(window.ForumEditor); }, { once: true });
        if (!document.querySelector('script[src="/js/forum-editor.js"]')) {
          var s = document.createElement('script');
          s.src = '/js/forum-editor.js';
          document.head.appendChild(s);
        }
      });
    }
    return editorPromise;
  }

  function isShown(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  // Loads a value written by the page's own script into the editor.
  function pushToEditor(wrapper, value) {
    var editor = wrapper._forumEditor;
    if (!editor) return;
    var html = toEditorHtml(value);
    if ((editor.isEmpty ? '' : editor.getHTML()) === html) return;
    editor.commands.setContent(html || '', { emitUpdate: false });
  }

  function watchValue(ta, wrapper) {
    Object.defineProperty(ta, 'value', {
      configurable: true,
      get: function () { return proto.get.call(ta); },
      set: function (v) {
        proto.set.call(ta, v);
        if (!wrapper._forumSyncing) pushToEditor(wrapper, v);
      },
    });
  }

  function upgrade(ta) {
    if (ta._richDoc) return;
    var max = Number(ta.getAttribute('maxlength') || 0);
    if (max && max < 2000) return;
    if (ta.closest('[data-forum-editor]')) return;

    var wrapper = document.createElement('div');
    wrapper.className = 'rich-doc';
    wrapper.setAttribute('data-forum-editor', '');
    wrapper.innerHTML = toolbarHtml || '';
    var editable = document.createElement('div');
    editable.className = 'forum-editable';
    editable.setAttribute('data-forum-editable', '');
    editable.setAttribute('data-placeholder', ta.getAttribute('placeholder') || 'Start writing…');
    editable.innerHTML = toEditorHtml(proto.get.call(ta));
    wrapper.appendChild(editable);
    wrapper._forumBodyInput = ta;
    ta._richDoc = wrapper;

    // Inside a <label>, the toolbar's buttons would become the label's
    // control (a click on the page would press "Source") - so the editor
    // goes right after the label instead.
    var label = ta.closest('label');
    if (label) label.after(wrapper);
    else ta.before(wrapper);

    if (ta.required) {
      ta.required = false;
      ta.setAttribute('data-rich-required', '');
    }
    ta.removeAttribute('maxlength');
    ta.hidden = true;
    ta.classList.add('rich-doc-source');
    watchValue(ta, wrapper);

    var form = ta.form;
    if (form && !form._richDocHooked) {
      form._richDocHooked = true;
      form.addEventListener('reset', function () {
        setTimeout(function () {
          form.querySelectorAll('textarea.rich-doc-source').forEach(function (t) {
            if (t._richDoc) pushToEditor(t._richDoc, proto.get.call(t));
          });
        });
      });
      form.addEventListener('submit', function (e) {
        var missing = Array.prototype.find.call(form.querySelectorAll('textarea[data-rich-required]'), function (t) {
          return !proto.get.call(t).replace(/<[^>]*>/g, '').trim();
        });
        if (missing && missing._richDoc) {
          e.preventDefault();
          e.stopImmediatePropagation();
          var ed = missing._richDoc._forumEditor;
          if (ed) ed.commands.focus();
          alert('Please fill in the description.');
        }
      }, true);
    }

    loadEditor().then(function (api) {
      if (wrapper.isConnected && api) api.init(wrapper);
    });
  }

  function scan() {
    // Editors whose textarea left the page (a background save swapped in
    // fresh markup) go too; the new textarea gets its own editor below.
    document.querySelectorAll('.rich-doc[data-forum-editor]').forEach(function (w) {
      if (!w._forumBodyInput || !w._forumBodyInput.isConnected) {
        if (w._forumEditor) w._forumEditor.destroy();
        w.remove();
      }
    });
    var todo = Array.prototype.filter.call(document.querySelectorAll(SELECTOR), function (ta) {
      return !ta._richDoc && isShown(ta);
    });
    if (!todo.length) return;
    loadToolbar().then(function () { todo.forEach(upgrade); });
  }

  var queued = false;
  function queueScan() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      scan();
    });
  }

  function start() {
    scan();
    // Boxes inside dialogs, drop-downs and tabs get their editor the
    // first time they are shown (keeps long lists of edit forms fast).
    new MutationObserver(queueScan).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'hidden', 'class', 'style'],
    });
    document.addEventListener('toggle', queueScan, true);
    document.addEventListener('background-save:updated', queueScan);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
