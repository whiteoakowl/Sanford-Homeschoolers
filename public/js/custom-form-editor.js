// Main Admin > Forms editor (Build tab): click a field on the canvas to
// select it (blue outline + floating toolbar) and open its Field
// Properties on the right; General / Logic / Advanced tabs; search the
// "Add a Field" palette; color pickers paired with hex boxes; label /
// placeholder / help text typed in Properties show on the canvas as you
// type (Save Field stores them).
(function () {
  if (window.__customFormEditorInstalled) return;
  window.__customFormEditorInstalled = true;

  // Phones/tablets: Add a Field and Field Properties open as bottom
  // sheets over the form instead of sitting far below it.
  function isNarrow() {
    return window.matchMedia('(max-width: 1100px)').matches;
  }
  function layoutEl() {
    return document.querySelector('[data-cfe-layout]');
  }
  function setSheet(name) {
    var layout = layoutEl();
    if (!layout) return;
    layout.classList.toggle('cfe-palette-open', name === 'palette');
    layout.classList.toggle('cfe-props-open', name === 'props');
    var backdrop = layout.querySelector('.cfe-sheet-backdrop');
    if (backdrop) backdrop.hidden = !name || !isNarrow();
    document.body.classList.toggle('cfe-sheet-lock', !!name && isNarrow());
  }

  // Up/down arrows on the field toolbar (easier than dragging on a
  // phone) - same save as drag-reorder.
  function moveField(fieldEl, dir) {
    var container = fieldEl.closest('[data-homepage-blocks-container]');
    if (!container) return;
    var sibling = dir === 'up' ? fieldEl.previousElementSibling : fieldEl.nextElementSibling;
    while (sibling && !sibling.hasAttribute('data-homepage-block-row')) sibling = dir === 'up' ? sibling.previousElementSibling : sibling.nextElementSibling;
    if (!sibling) return;
    if (dir === 'up') container.insertBefore(fieldEl, sibling);
    else container.insertBefore(sibling, fieldEl);
    var blockIds = Array.prototype.map.call(container.querySelectorAll(':scope > [data-homepage-block-row]'), function (r) { return r.getAttribute('data-homepage-block-row'); });
    var extra;
    try { extra = JSON.parse(container.getAttribute('data-reorder-extra') || '{}'); } catch (err) { extra = {}; }
    extra.blockIds = blockIds;
    fetch(container.getAttribute('data-reorder-url'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      body: JSON.stringify(extra),
    }).catch(function () {});
    fieldEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function selectField(id, opts) {
    var panel = document.querySelector('[data-cfe-props-panel]');
    if (!panel) return;
    document.querySelectorAll('[data-cfe-field]').forEach(function (el) {
      var on = el.getAttribute('data-cfe-field') === String(id);
      el.classList.toggle('is-selected', on);
      if (on) el.setAttribute('aria-pressed', 'true');
      else el.removeAttribute('aria-pressed');
    });
    var found = false;
    panel.querySelectorAll('[data-cfe-props]').forEach(function (form) {
      var on = form.getAttribute('data-cfe-props') === String(id);
      form.hidden = !on;
      if (on) found = true;
    });
    var empty = panel.querySelector('[data-cfe-props-empty]');
    if (empty) empty.hidden = found;
    if (found && window.history && window.history.replaceState) {
      var url = new URL(window.location.href);
      if (id) url.searchParams.set('field', id);
      else url.searchParams.delete('field');
      url.searchParams.delete('notice');
      url.searchParams.delete('saved');
      window.history.replaceState(null, '', url.toString());
    }
    if (found) setSheet(isNarrow() ? 'props' : null);
    if (found && opts && opts.focus && !isNarrow()) {
      var first = panel.querySelector('[data-cfe-props="' + id + '"] input[name="label"]');
      if (first) first.focus();
    }
  }

  function closeProps(e) {
    e.preventDefault();
    var panel = document.querySelector('[data-cfe-props-panel]');
    if (!panel) return;
    panel.querySelectorAll('[data-cfe-props]').forEach(function (form) { form.hidden = true; });
    var empty = panel.querySelector('[data-cfe-props-empty]');
    if (empty) empty.hidden = false;
    document.querySelectorAll('[data-cfe-field].is-selected').forEach(function (el) {
      el.classList.remove('is-selected');
      el.removeAttribute('aria-pressed');
    });
    setSheet(null);
  }

  document.addEventListener('click', function (e) {
    var openPalette = e.target.closest('[data-cfe-open-palette]');
    if (openPalette) {
      if (isNarrow()) setSheet('palette');
      var search = document.querySelector('[data-cfe-field-search]');
      if (search) {
        if (!isNarrow()) search.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        if (!isNarrow()) search.focus();
      }
      return;
    }
    if (e.target.closest('[data-cfe-sheet-close]')) {
      var layout = layoutEl();
      if (layout && layout.classList.contains('cfe-props-open')) return closeProps(e);
      setSheet(null);
      return;
    }
    var move = e.target.closest('[data-cfe-move]');
    if (move) {
      moveField(move.closest('[data-cfe-field]'), move.getAttribute('data-cfe-move'));
      return;
    }
    var close = e.target.closest('[data-cfe-close]');
    if (close) return closeProps(e);

    var selectBtn = e.target.closest('[data-cfe-select]');
    if (selectBtn) {
      selectField(selectBtn.getAttribute('data-cfe-select'), { focus: true });
      return;
    }

    // Toolbar buttons (duplicate/delete/drag) do their own thing.
    if (e.target.closest('.cfe-field-toolbar')) return;
    var fieldEl = e.target.closest('[data-cfe-field]');
    if (fieldEl) {
      selectField(fieldEl.getAttribute('data-cfe-field'));
      return;
    }

    var tab = e.target.closest('[data-cfe-props-tab]');
    if (tab) {
      var form = tab.closest('[data-cfe-props]');
      var name = tab.getAttribute('data-cfe-props-tab');
      form.querySelectorAll('[data-cfe-props-tab]').forEach(function (t) {
        var on = t === tab;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      form.querySelectorAll('[data-cfe-props-pane]').forEach(function (pane) {
        pane.hidden = pane.getAttribute('data-cfe-props-pane') !== name;
      });
      return;
    }

    var clear = e.target.closest('[data-cfe-color-clear]');
    if (clear) {
      var scope = clear.closest('form');
      var key = clear.getAttribute('data-cfe-color-clear');
      var text = scope.querySelector('[data-cfe-color-text="' + key + '"]');
      if (text) {
        text.value = '';
        text.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var fieldEl = e.target.matches && e.target.matches('[data-cfe-field]') ? e.target : null;
    if (!fieldEl) return;
    e.preventDefault();
    selectField(fieldEl.getAttribute('data-cfe-field'), { focus: true });
  });

  document.addEventListener('input', function (e) {
    // Color swatch <-> hex text box.
    var swatchKey = e.target.getAttribute && e.target.getAttribute('data-cfe-color-swatch');
    if (swatchKey) {
      var text = e.target.closest('form').querySelector('[data-cfe-color-text="' + swatchKey + '"]');
      if (text) {
        text.value = e.target.value;
        text.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    var textKey = e.target.getAttribute && e.target.getAttribute('data-cfe-color-text');
    if (textKey && /^#[0-9a-f]{6}$/i.test(e.target.value)) {
      var swatch = e.target.closest('form').querySelector('[data-cfe-color-swatch="' + textKey + '"]');
      if (swatch) swatch.value = e.target.value;
    }

    // Palette search.
    if (e.target.matches('[data-cfe-field-search]')) {
      var q = e.target.value.trim().toLowerCase();
      var shown = 0;
      document.querySelectorAll('[data-cfe-type-label]').forEach(function (btn) {
        var match = !q || btn.getAttribute('data-cfe-type-label').indexOf(q) !== -1;
        btn.hidden = !match;
        if (match) shown += 1;
      });
      var empty = document.querySelector('[data-cfe-search-empty]');
      if (empty) empty.hidden = shown > 0;
      return;
    }

    // Live canvas updates while typing in Field Properties.
    var live = e.target.getAttribute && e.target.getAttribute('data-cfe-live');
    var propsForm = e.target.closest && e.target.closest('[data-cfe-props]');
    if (!live || !propsForm) return;
    var id = propsForm.getAttribute('data-cfe-props');
    var type = propsForm.getAttribute('data-cf-field-type');
    var body = document.querySelector('[data-cfe-field="' + id + '"] .cfe-field-body');
    if (!body) return;
    var value = e.target.value;
    if (live === 'label') {
      if (type === 'heading') {
        var h = body.querySelector('.cf-heading');
        if (h) h.textContent = value;
        return;
      }
      var label = body.querySelector('.cf-field > label, .cf-field > .cf-field-label, .cf-field label:first-child');
      if (label && label.firstChild && label.firstChild.nodeType === Node.TEXT_NODE) label.firstChild.textContent = value + (label.querySelector('.cf-required-star') ? ' ' : '');
    } else if (live === 'placeholder') {
      var input = body.querySelector('input[placeholder], textarea[placeholder], input[type="text"], input[type="email"], input[type="tel"], input[type="url"], input[type="number"], textarea');
      if (input) input.setAttribute('placeholder', value);
    } else if (live === 'help') {
      if (type === 'paragraph') {
        var p = body.querySelector('.cf-paragraph');
        if (p) p.textContent = value;
        return;
      }
      var hint = body.querySelector('.cf-field > p.hint');
      if (hint) hint.textContent = value;
    }
  });

  // Page state comes from the URL (?field=<id>): on first load, and again
  // after every background save (public/js/background-save.js updates
  // the page in place instead of reloading, keeping attributes this
  // script changed - so selection, open panels and sheets are re-applied
  // here from scratch each time).
  function syncFromUrl() {
    var id = new URL(window.location.href).searchParams.get('field');
    var hasField = id && document.querySelector('[data-cfe-field="' + id + '"]');
    if (hasField) {
      selectField(id);
      var selected = document.querySelector('[data-cfe-field].is-selected');
      if (selected) selected.scrollIntoView({ block: 'nearest' });
    } else {
      var panel = document.querySelector('[data-cfe-props-panel]');
      if (panel) {
        panel.querySelectorAll('[data-cfe-props]').forEach(function (form) { form.hidden = true; });
        var empty = panel.querySelector('[data-cfe-props-empty]');
        if (empty) empty.hidden = false;
      }
      document.querySelectorAll('[data-cfe-field].is-selected').forEach(function (el) {
        el.classList.remove('is-selected');
        el.removeAttribute('aria-pressed');
      });
      setSheet(null);
    }
    var saved = document.querySelector('[data-cfe-saved]');
    if (saved) {
      saved.classList.remove('is-faded');
      setTimeout(function () { saved.classList.add('is-faded'); }, 4000);
    }
  }
  // The address bar is updated right after this event - read it a tick later.
  document.addEventListener('background-save:updated', function () { setTimeout(syncFromUrl, 0); });

  document.addEventListener('DOMContentLoaded', function () {
    syncFromUrl();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && layoutEl() && (layoutEl().classList.contains('cfe-palette-open') || layoutEl().classList.contains('cfe-props-open'))) setSheet(null);
    });
    // Close the More menu when clicking elsewhere.
    document.addEventListener('click', function (e) {
      document.querySelectorAll('details.cfe-more[open]').forEach(function (d) {
        if (!d.contains(e.target)) d.removeAttribute('open');
      });
    });
  });
})();
