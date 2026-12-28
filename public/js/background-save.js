// A real request: "All features across the entire site. All portals,
// should save things in the background instead of refreshing the page."
//
// Every POST form on the site is sent with fetch() instead of a page
// load. The server (middleware/backgroundSave.js) answers a redirect
// with JSON naming where it would have gone:
//   - back to this same page: that page is fetched and the page's
//     <main> is updated in place (Idiomorph), keeping scroll position,
//     open dropdowns, open popups, anything other scripts added to the
//     page, and anything typed into other forms that wasn't saved yet;
//   - a different page (or a payment page): the browser goes there, as
//     before.
// A page rendered straight back (e.g. a form with an error) updates
// <main> the same way. Downloads are saved as files.
//
// Opt out with data-no-background on a form (or any parent element).
// A form whose own script already handles the submit (calls
// preventDefault) is left alone. If anything unexpected happens the
// page falls back to a normal load, so nothing is ever worse than before.
//
// Loaded first among the deferred scripts in partials/head.ejs so it
// can start watching the page before other scripts change it.
(function () {
  if (!window.fetch || !window.DOMParser || !window.Idiomorph || !window.history || !window.MutationObserver) return;

  // --- What other scripts (and the person) changed after the page loaded.
  const jsAdded = new WeakSet();
  const clientAttrs = new WeakMap();
  function noteRecords(records) {
    records.forEach((r) => {
      if (r.type === 'childList') {
        r.addedNodes.forEach((n) => {
          if (n.nodeType === 1) jsAdded.add(n);
        });
      } else if (r.type === 'attributes') {
        let set = clientAttrs.get(r.target);
        if (!set) {
          set = new Set();
          clientAttrs.set(r.target, set);
        }
        set.add(r.attributeName);
      }
    });
  }
  const observer = new MutationObserver(noteRecords);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });

  // Attributes that are always taken from the server, even if a script
  // changed them: these carry saved state, not page state.
  const SERVER_OWNED_ATTRS = new Set(['data-confirmed', 'value', 'checked', 'selected', 'disabled', 'action', 'href', 'src']);

  // --- Small "Saving… / Saved" note.
  let toast = null;
  let toastTimer = null;
  function showToast(text, kind) {
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'background-save-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.dataset.kind = kind || 'info';
    toast.hidden = false;
    if (kind === 'ok' || kind === 'error') {
      toastTimer = setTimeout(() => {
        toast.hidden = true;
      }, kind === 'error' ? 4000 : 1400);
    }
  }

  function eligible(form) {
    if (!(form instanceof HTMLFormElement)) return false;
    if ((form.getAttribute('method') || 'get').toLowerCase() !== 'post') return false;
    const target = form.getAttribute('target');
    if (target && target !== '_self') return false;
    if (form.closest('[data-no-background]')) return false;
    // Print and file pages open as their own page, as before.
    if (/print|pdf|export|download|\.csv|\.xlsx/i.test(form.getAttribute('action') || '')) return false;
    let action;
    try {
      action = new URL(form.getAttribute('action') || window.location.href, window.location.href);
    } catch (e) {
      return false;
    }
    return action.origin === window.location.origin;
  }

  function cleanUrl(url) {
    const u = new URL(url, window.location.href);
    u.searchParams.delete('notice');
    u.searchParams.delete('error');
    return u.pathname + u.search + u.hash;
  }

  function hardNavigate(url) {
    window.location.assign(url);
  }

  function writeDocument(html) {
    document.open();
    document.write(html);
    document.close();
  }

  // --- Update <main> in place from a full page of HTML.
  function applyPage(html, submittedForm) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const newMain = doc.getElementById('main-content');
    const main = document.getElementById('main-content');
    if (!newMain || !main) return false;

    noteRecords(observer.takeRecords());

    // The popup the form was in: a plain popup closes after a save; a
    // popup whose content was loaded on the fly stays open and reloads.
    const formDialog = submittedForm ? submittedForm.closest('dialog') : null;
    if (formDialog && formDialog.open && !formDialog.dataset.fragmentUrl) formDialog.close();

    // Unsaved typing in other forms survives the update.
    const keepValues = [];
    main.querySelectorAll('input, textarea, select').forEach((el) => {
      if (submittedForm && el.form === submittedForm) return;
      if (el.type === 'file' || el.type === 'hidden' || el.type === 'submit' || el.type === 'button') return;
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked !== el.defaultChecked) keepValues.push({ el, checked: el.checked });
      } else if (el.tagName === 'SELECT') {
        const changed = Array.from(el.options).some((o) => o.selected !== o.defaultSelected);
        if (changed) keepValues.push({ el, value: el.value });
      } else if (el.value !== el.defaultValue) {
        keepValues.push({ el, value: el.value });
      }
    });

    // Pieces other scripts added (Back links, menus, popup content):
    // set aside, then put back in the same place afterwards.
    const newIds = new Set(Array.from(newMain.querySelectorAll('[id]')).map((el) => el.id));
    const setAside = [];
    main.querySelectorAll('*').forEach((el) => {
      if (!jsAdded.has(el) || (el.id && newIds.has(el.id))) return;
      for (let p = el.parentNode; p && p !== main; p = p.parentNode) {
        if (jsAdded.has(p)) return;
      }
      let next = el.nextSibling;
      while (next && (next.nodeType !== 1 || jsAdded.has(next))) next = next.nextSibling;
      setAside.push({ node: el, parent: el.parentNode, next });
    });
    setAside.forEach((s) => s.node.remove());

    const openFragments = Array.from(main.querySelectorAll('dialog[open]')).filter((d) => d.dataset.fragmentUrl);

    window.Idiomorph.morph(main, newMain.childNodes, {
      morphStyle: 'innerHTML',
      ignoreActiveValue: true,
      callbacks: {
        beforeAttributeUpdated(attr, el) {
          if (SERVER_OWNED_ATTRS.has(attr)) return true;
          const set = clientAttrs.get(el);
          return !(set && set.has(attr));
        },
      },
    });

    setAside.forEach((s) => {
      if (!s.parent || !s.parent.isConnected) return;
      s.parent.insertBefore(s.node, s.next && s.next.parentNode === s.parent ? s.next : null);
    });
    keepValues.forEach((k) => {
      if (!k.el.isConnected) return;
      if ('checked' in k && k.checked !== undefined) k.el.checked = k.checked;
      else k.el.value = k.value;
    });

    observer.takeRecords();

    openFragments.forEach((d) => {
      if (d.isConnected && window.loadFragmentIntoDialog) window.loadFragmentIntoDialog(d, d.dataset.fragmentUrl).catch(() => {});
    });

    document.dispatchEvent(new CustomEvent('background-save:updated', { detail: { form: submittedForm } }));
    window.dispatchEvent(new Event('resize'));
    return true;
  }

  function filenameFrom(res) {
    const cd = res.headers.get('Content-Disposition') || '';
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    return m ? decodeURIComponent(m[1]) : 'download';
  }

  async function followRedirect(url, form) {
    let target = new URL(url, window.location.href);
    if (target.origin !== window.location.origin) {
      hardNavigate(target.href);
      return 'navigating';
    }
    // Follow any further server redirects first: a save can bounce
    // through another address and still land back on this same page.
    const res = await fetch(target.href, { credentials: 'same-origin', headers: { Accept: 'text/html', 'X-Background-Save': '1' } });
    if (res.url) target = new URL(res.url);
    if (target.origin !== window.location.origin || target.pathname !== window.location.pathname) {
      hardNavigate(target.href);
      return 'navigating';
    }
    const html = await res.text();
    if (!applyPage(html, form)) {
      hardNavigate(target.href);
      return 'navigating';
    }
    window.history.replaceState(window.history.state, '', cleanUrl(target.href));
    const err = target.searchParams.get('error');
    return err ? { error: err } : 'ok';
  }

  const busy = new WeakSet();

  async function send(form, submitter, nativeFallback) {
    if (busy.has(form)) return;
    busy.add(form);
    showToast('Saving…');
    // A button's own formaction (e.g. a Delete button inside an edit
    // form) wins over the form's action - a real bug report: "When
    // deleting a policy it should disappear immediately" (Delete was
    // posting to the form's Save address instead).
    const action = submitter && submitter.hasAttribute('formaction') ? submitter.formAction : form.action;
    let data;
    try {
      data = submitter ? new FormData(form, submitter) : new FormData(form);
    } catch (e) {
      data = new FormData(form);
      if (submitter && submitter.name) data.append(submitter.name, submitter.value || '');
    }
    const multipart = (form.getAttribute('enctype') || '').toLowerCase() === 'multipart/form-data';
    const body = multipart ? data : new URLSearchParams(data);
    delete form.dataset.confirmed;

    let res;
    try {
      res = await fetch(action, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Background-Save': '1',
          'X-CSRF-Token': window.CSRF_TOKEN || '',
          Accept: 'text/html, application/json;q=0.9, */*;q=0.8',
        },
        body,
      });
    } catch (e) {
      busy.delete(form);
      showToast('Could not reach the server. Trying again…', 'error');
      nativeFallback();
      return;
    }

    try {
      const type = res.headers.get('Content-Type') || '';
      let outcome = 'ok';
      if (type.includes('application/json')) {
        const json = await res.json().catch(() => ({}));
        if (json && json.backgroundRedirect) outcome = await followRedirect(json.backgroundRedirect, form);
        else if (!res.ok || (json && json.ok === false)) outcome = { error: (json && json.error) || 'Could not save that.' };
      } else if (type.includes('text/html')) {
        const html = await res.text();
        if (!applyPage(html, form)) {
          writeDocument(html);
          return;
        }
        if (!res.ok) outcome = { error: res.status === 403 ? 'Please reload the page and try again.' : 'Could not save that.' };
      } else if (res.ok) {
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filenameFrom(res);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      } else {
        const text = await res.text().catch(() => '');
        outcome = { error: text && text.length < 200 ? text : 'Could not save that.' };
      }
      if (outcome === 'navigating') return;
      if (outcome && outcome.error) showToast(outcome.error, 'error');
      else showToast('Saved', 'ok');
    } catch (e) {
      // Something unexpected: show the result the plain way.
      if (window.console) console.error('background-save', e);
      hardNavigate(window.location.href);
    } finally {
      busy.delete(form);
    }
  }

  window.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    const form = e.target;
    if (!eligible(form)) return;
    const submitter = e.submitter && e.submitter.form === form ? e.submitter : null;
    if (submitter && submitter.hasAttribute('formaction') && /print|pdf|export|download|\.csv|\.xlsx/i.test(submitter.getAttribute('formaction'))) return;
    if (submitter && submitter.getAttribute('formtarget') && submitter.getAttribute('formtarget') !== '_self') return;
    e.preventDefault();
    send(form, submitter, () => nativeSubmit.call(form));
  });

  // onchange="this.form.submit()" never fires a submit event.
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    if (!eligible(this)) return nativeSubmit.call(this);
    const form = this;
    send(form, null, () => nativeSubmit.call(form));
  };
})();
