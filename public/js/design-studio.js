// Design Studio - the Canva-style designer for name tags, Setup/Cleanup and
// Custom badges, and schedule cards (views/partials/design-studio.ejs).
//
// A design is { background, backgroundOpacity, backgroundGradient,
// elements: [...] }; public/js/name-tag-render-core.js turns it into the
// same markup the print pages use, so what's designed here is what prints.
//
// Desktop: tool rail + panel on the left, canvas in the middle, a toolbar
// for whatever is selected above it and a details panel on the right.
// Phone: the studio fills the screen, tools sit in a bottom bar and every
// panel opens as a sheet from the bottom; pinch to zoom, drag to pan.
(function () {
  const root = document.getElementById('design-studio');
  if (!root) return;
  const Render = window.NameTagRenderCore;
  const $ = (id) => document.getElementById(id);

  // ---------- Designs ----------
  const nameTagSeed = readJson('name-tag-data');
  const cardSeed = readJson('schedule-card-data');
  const docs = {};

  function readJson(id) {
    const el = $(id);
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (err) { return null; }
  }

  const NAME_TAG_PLACEHOLDERS = {
    student: { name: 'Alex Student', fullName: 'Alex Student', schoolYear: '2026 – 2027', gradeLine: '5th Grade', gradeLevel: '5th Grade', allergies: 'Peanut allergy', memberCode: 'ID#012345', barcodeValue: '0123456789' },
    parent: {
      name: 'Jordan Parent',
      fullName: 'Jordan Parent',
      schoolYear: '2026 – 2027',
      mondaySetupCleanup: 'Monday - Chairs & Tables',
      wednesdaySetupCleanup: 'Wednesday - Snack Table',
      setupCleanupDays: ['Monday - Chairs & Tables', 'Wednesday - Snack Table'],
      memberCode: 'ID#012345',
      barcodeValue: '0123456789',
    },
    admin: { name: 'Sam Admin', fullName: 'Sam Admin', schoolYear: '2026 – 2027', positionLine: 'President • Fundraising Coordinator', adminPosition: ['President', 'Fundraising Coordinator'], memberCode: 'ID#012345', barcodeValue: '0123456789' },
    setupCleanup: { day: 'Monday', title: 'Snack Table', leaderLabel: 'Leader: Jordan Parent', description: 'Set up the snack table and chairs before 9am.', barcodeValue: '012345', taskNumber: '3' },
    custom: { badgeNumber: '', title: 'Sample Badge', description: 'Custom badge text goes here.' },
  };
  const NAME_TAG_LABELS = { student: 'Student Name Tag', parent: 'Parent Name Tag', admin: 'Admin Name Tag', setupCleanup: 'Setup/Cleanup Badge', custom: 'Custom Badge' };
  const MEMBER_TAGS = ['student', 'parent', 'admin'];

  if (nameTagSeed) {
    const base = nameTagSeed.basePath || '/admin/name-tag';
    Object.keys(NAME_TAG_LABELS).forEach((key) => {
      if (!nameTagSeed.templates || !nameTagSeed.templates[key]) return;
      docs[key] = {
        key,
        label: NAME_TAG_LABELS[key],
        width: nameTagSeed.badgeWidth,
        height: nameTagSeed.badgeHeight,
        layout: clone(nameTagSeed.templates[key]),
        defaultLayout: clone((nameTagSeed.defaultLayouts || {})[key] || { elements: [] }),
        fields: (nameTagSeed.fieldsByType || {})[key] || [],
        tableFields: [],
        placeholder: NAME_TAG_PLACEHOLDERS[key],
        fontFamilies: nameTagSeed.fontFamilies || [],
        shapeTypes: nameTagSeed.shapeTypes || [],
        barcode: true,
        save: (layout) => postJson(base + '/template/' + key, { layout }),
        uploadUrl: base + '/design-image',
        primaryField: key === 'setupCleanup' || key === 'custom' ? 'title' : 'name',
      };
    });
  }
  if (cardSeed) {
    const base = cardSeed.basePath || '/admin/schedule';
    docs.scheduleCard = {
      key: 'scheduleCard',
      label: 'Schedule Card',
      width: cardSeed.cardWidth,
      height: cardSeed.cardHeight,
      layout: clone(cardSeed.template),
      defaultLayout: clone(cardSeed.defaultLayout || { elements: [] }),
      fields: cardSeed.fields || [],
      tableFields: cardSeed.tableFields || [],
      placeholder: {
        name: 'Alex Student',
        allergy: 'Allergies/Medical: Peanut allergy',
        primaryParentPhone: 'Parent Phone: (555) 123-4567',
        mondaySchedule: [
          { time: '9:00 - 9:45 AM', className: 'Math', room: 'Room 12' },
          { time: '10:00 - 10:45 AM', className: 'Science', room: 'Room 8' },
        ],
        wednesdaySchedule: [{ time: '9:00 - 9:45 AM', className: 'Art', room: 'Room 3' }],
      },
      fontFamilies: cardSeed.fontFamilies || [],
      shapeTypes: cardSeed.shapeTypes || [],
      barcode: false,
      save: (layout) => postJson(base + '/design/template', { layout }),
      uploadUrl: base + '/design-image',
      primaryField: 'name',
    };
  }
  // Flyers/Booklets (routes/booklets.js): each page of the booklet is its
  // own design, picked from the same menu; pages are added, copied, moved
  // and deleted from the More menu.
  const bookletSeed = readJson('booklet-data');
  if (bookletSeed) {
    (bookletSeed.pages || []).forEach((p) => {
      const key = 'page-' + p.id;
      docs[key] = {
        key,
        label: 'Page ' + p.number,
        pageId: p.id,
        booklet: true,
        width: bookletSeed.width,
        height: bookletSeed.height,
        layout: clone(p.layout),
        defaultLayout: { elements: [] },
        fields: [],
        tableFields: [],
        placeholder: {},
        fontFamilies: bookletSeed.fontFamilies || [],
        shapeTypes: bookletSeed.shapeTypes || [],
        barcode: false,
        save: (layout) => postJson(bookletSeed.basePath + '/pages/' + p.id, { layout }),
        uploadUrl: bookletSeed.basePath + '/image',
        primaryField: 'custom',
        sizeLabel: bookletSeed.sizeLabel,
        pageTemplates: bookletSeed.pageTemplates || [],
      };
    });
  }
  Object.values(docs).forEach((d) => {
    d.layout.elements = Array.isArray(d.layout.elements) ? d.layout.elements : [];
    // A portrait layout (layout.orientation === 'portrait') is designed
    // upright: the canvas swaps width and height. Prints turn it to fit the
    // usual badge (NameTagRenderCore.renderBadgeLayout).
    const baseWidth = d.width;
    const baseHeight = d.height;
    d.baseWidth = baseWidth;
    d.baseHeight = baseHeight;
    Object.defineProperty(d, 'width', { get: () => (d.layout && d.layout.orientation === 'portrait' ? baseHeight : baseWidth) });
    Object.defineProperty(d, 'height', { get: () => (d.layout && d.layout.orientation === 'portrait' ? baseWidth : baseHeight) });
    d.history = [clone(d.layout)];
    d.historyIndex = 0;
    d.dirty = false;
  });
  if (!Object.keys(docs).length) return;

  // ---------- State ----------
  let doc = docs[root.dataset.initial] || docs[Object.keys(docs)[0]];
  let selection = []; // element ids
  let zoom = 1;
  let showGrid = false;
  let snapToGrid = false;
  let openPanel = null; // rail panel key
  let inspectorSection = null; // phone: which inspector section is open
  let cropId = null;
  let clipboard = null;
  let saveTimer = null;
  let saving = false;
  let idCounter = 1;
  const GRID = 8;
  const MIN_SIZE = 8;
  const SNAP_PX = 6;

  const els = {
    shell: $('ds-shell'), launch: $('ds-launch'), launchBtn: $('ds-launch-btn'), launchPreview: $('ds-launch-preview'),
    exitBtn: $('ds-exit-btn'), docSelect: $('ds-doc-select'), sizeLabel: $('ds-size-label'),
    undo: $('ds-undo'), redo: $('ds-redo'), status: $('ds-status'), saveBtn: $('ds-save-btn'),
    moreBtn: $('ds-more-btn'), moreMenu: $('ds-more-menu'), copyAll: $('ds-copy-all'),
    rail: $('ds-rail'), mobileBar: $('ds-mobile-bar'),
    panel: $('ds-panel'), panelTitle: $('ds-panel-title'), panelBody: $('ds-panel-body'),
    inspector: $('ds-inspector'), inspectorTitle: $('ds-inspector-title'), inspectorBody: $('ds-inspector-body'),
    workspace: $('ds-workspace'), context: $('ds-context'), stage: $('ds-stage'), page: $('ds-page'),
    canvas: $('ds-canvas'), grid: $('ds-grid'), guides: $('ds-guides'), overlay: $('ds-overlay'), marquee: $('ds-marquee'),
    zoomRange: $('ds-zoom-range'), zoomIn: $('ds-zoom-in'), zoomOut: $('ds-zoom-out'), zoomFit: $('ds-zoom-fit'),
    shortcuts: $('ds-shortcuts'),
  };

  const isPhone = () => window.matchMedia('(max-width: 820px)').matches;

  // ---------- Helpers ----------
  function clone(v) { return JSON.parse(JSON.stringify(v == null ? null : v)); }
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function round(v) { return Math.round(v * 10) / 10; }
  function newId(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + (idCounter++); }
  function elements() { return doc.layout.elements; }
  function findEl(id) { return elements().find((e) => e.id === id); }
  function selectedEls() { return selection.map(findEl).filter(Boolean); }
  function single() { const s = selectedEls(); return s.length === 1 ? s[0] : null; }
  function h(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    [].concat(children || []).forEach((c) => { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return node;
  }
  function icon(name) { return '<svg class="icon"><use href="#icon-' + name + '"/></svg>'; }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    if (res.status === 401) return { ok: false, expired: true };
    return res.json().catch(() => ({ ok: false }));
  }

  function fieldLabel(field) {
    if (field === 'custom') return 'Your text';
    const f = doc.fields.concat(doc.tableFields).find((x) => x.field === field);
    return f ? f.label : field;
  }

  function elName(el) {
    if (el.type === 'text') return el.field === 'custom' ? (el.text || 'Text').slice(0, 28) : fieldLabel(el.field);
    if (el.type === 'shape') {
      const t = doc.shapeTypes.find((s) => s.value === el.shapeType);
      return t ? t.label : 'Shape';
    }
    if (el.type === 'image') return 'Image';
    if (el.type === 'barcode') return 'Barcode';
    if (el.type === 'table') return fieldLabel(el.field);
    return el.type;
  }

  // ---------- History and saving ----------
  function commit(opts) {
    doc.history = doc.history.slice(0, doc.historyIndex + 1);
    doc.history.push(clone(doc.layout));
    if (doc.history.length > 80) doc.history.shift();
    doc.historyIndex = doc.history.length - 1;
    doc.dirty = true;
    refreshHistory();
    scheduleSave();
    if (!opts || opts.render !== false) refresh();
  }

  function restore(index) {
    doc.historyIndex = index;
    doc.layout = clone(doc.history[index]);
    selection = selection.filter((id) => findEl(id));
    cropId = null;
    doc.dirty = true;
    scheduleSave();
    refresh();
    refreshHistory();
  }
  function undo() { if (doc.historyIndex > 0) restore(doc.historyIndex - 1); }
  function redo() { if (doc.historyIndex < doc.history.length - 1) restore(doc.historyIndex + 1); }
  function refreshHistory() {
    els.undo.disabled = doc.historyIndex <= 0;
    els.redo.disabled = doc.historyIndex >= doc.history.length - 1;
  }

  function setStatus(text, kind) {
    els.status.textContent = text;
    els.status.dataset.kind = kind || '';
  }

  // Changes save on their own a moment after you stop editing.
  function scheduleSave() {
    setStatus('Unsaved changes', 'pending');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveDoc(doc), 1500);
  }

  async function saveDoc(target) {
    clearTimeout(saveTimer);
    if (!target.dirty) { setStatus('All changes saved', 'ok'); return true; }
    if (saving) { saveTimer = setTimeout(() => saveDoc(target), 400); return false; }
    saving = true;
    setStatus('Saving…', 'pending');
    const snapshot = clone(target.layout);
    try {
      const data = await target.save(snapshot);
      if (data.expired) { setStatus('Signed out - refresh the page and sign in again', 'error'); return false; }
      if (!data.ok) { setStatus("Couldn't save - try again", 'error'); return false; }
      if (JSON.stringify(snapshot) === JSON.stringify(target.layout)) target.dirty = false;
      setStatus(target.dirty ? 'Unsaved changes' : 'All changes saved', target.dirty ? 'pending' : 'ok');
      return true;
    } catch (err) {
      setStatus("Couldn't save - check your connection", 'error');
      return false;
    } finally {
      saving = false;
    }
  }

  window.addEventListener('beforeunload', (e) => {
    if (Object.values(docs).some((d) => d.dirty)) {
      Object.values(docs).forEach((d) => { if (d.dirty) saveDoc(d); });
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---------- Rendering ----------
  function refresh() {
    renderCanvas();
    renderContext();
    renderInspector();
    if (openPanel === 'layers') renderPanel();
  }

  function renderCanvas() {
    const layout = doc.layout;
    els.canvas.style.width = doc.width + 'px';
    els.canvas.style.height = doc.height + 'px';
    els.canvas.style.background = Render.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient);
    els.canvas.innerHTML = Render.renderBadgeElements(layout.elements, doc.placeholder);
    els.canvas.querySelectorAll('.badge-el').forEach((node) => {
      const el = findEl(node.dataset.id);
      if (el && el.locked) node.classList.add('ds-locked');
    });
    if (window.renderNameTagBarcodes) window.renderNameTagBarcodes(els.canvas);
    if (window.runBadgeAutoFit) window.runBadgeAutoFit(els.canvas);
    renderOverlay();
  }

  // Draws the selection outline, resize handles and rotate handle.
  function renderOverlay() {
    els.overlay.innerHTML = '';
    const sel = selectedEls();
    sel.forEach((el) => {
      const box = h('div', { class: 'ds-sel-box' + (sel.length > 1 ? ' ds-sel-multi' : '') + (el.locked ? ' ds-sel-locked' : '') });
      placeBox(box, el);
      els.overlay.appendChild(box);
    });
    const el = single();
    if (sel.length > 1) {
      const b = bounds(sel);
      const group = h('div', { class: 'ds-sel-box ds-sel-group' });
      placeBox(group, b);
      els.overlay.appendChild(group);
      return;
    }
    if (!el || el.locked || cropId) return;
    const box = els.overlay.lastChild;
    const corners = ['nw', 'ne', 'se', 'sw'];
    const edges = el.type === 'text' || el.type === 'shape' || el.type === 'barcode' || el.type === 'table' || el.type === 'image' ? ['n', 'e', 's', 'w'] : [];
    corners.concat(edges).forEach((handle) => {
      const node = h('div', { class: 'ds-handle ds-handle-' + handle, 'data-handle': handle });
      node.addEventListener('pointerdown', (e) => startResize(e, el, handle));
      box.appendChild(node);
    });
    const rot = h('div', { class: 'ds-rotate', title: 'Drag to rotate', html: icon('rotate') });
    rot.addEventListener('pointerdown', (e) => startRotate(e, el));
    box.appendChild(rot);
  }

  function placeBox(node, r) {
    node.style.left = r.x * zoom + 'px';
    node.style.top = r.y * zoom + 'px';
    node.style.width = r.width * zoom + 'px';
    node.style.height = r.height * zoom + 'px';
    if (r.rotation) node.style.transform = 'rotate(' + r.rotation + 'deg)';
  }

  function bounds(list) {
    const x1 = Math.min(...list.map((e) => e.x));
    const y1 = Math.min(...list.map((e) => e.y));
    const x2 = Math.max(...list.map((e) => e.x + e.width));
    const y2 = Math.max(...list.map((e) => e.y + e.height));
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  // ---------- Zoom ----------
  // The canvas re-fits itself whenever its area changes size (a panel opens,
  // the window resizes) until someone zooms by hand.
  let autoFit = true;
  function userZoom(z, anchor) { autoFit = false; setZoom(z, anchor); }

  function setZoom(z, anchor) {
    const old = zoom;
    zoom = clamp(Math.round(z * 100) / 100, 0.25, 4);
    els.canvas.style.transform = 'scale(' + zoom + ')';
    els.page.style.width = doc.width * zoom + 'px';
    els.page.style.height = doc.height * zoom + 'px';
    els.grid.style.backgroundSize = GRID * zoom + 'px ' + GRID * zoom + 'px';
    els.zoomRange.value = Math.round(zoom * 100);
    els.zoomFit.textContent = Math.round(zoom * 100) + '%';
    renderOverlay();
    if (anchor && old !== zoom) {
      // Keep the point under the fingers/cursor in place.
      const ratio = zoom / old;
      els.stage.scrollLeft = (els.stage.scrollLeft + anchor.x) * ratio - anchor.x;
      els.stage.scrollTop = (els.stage.scrollTop + anchor.y) * ratio - anchor.y;
    }
  }

  function fitZoom() {
    const cs = getComputedStyle(els.stage);
    const w = els.stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const hgt = els.stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (w <= 0 || hgt <= 0) return;
    autoFit = true;
    setZoom(Math.min(w / doc.width, hgt / doc.height, 3));
  }
  if (window.ResizeObserver) {
    let lastSize = '';
    new ResizeObserver(() => {
      const size = els.stage.clientWidth + 'x' + els.stage.clientHeight;
      if (size === lastSize) return;
      lastSize = size;
      if (autoFit && els.stage.clientWidth > 0) fitZoom();
    }).observe(els.stage);
  }

  // On a phone the open sheet covers the bottom of the screen, so the card
  // shrinks into the space left above it (and grows back when it closes).
  let sheetPad = '';
  function updateSheetSpace() {
    let pad = '';
    if (isPhone()) {
      const sheet = !els.panel.hidden ? els.panel : !els.inspector.hidden ? els.inspector : null;
      if (sheet) {
        // Measured without the sheet's slide-up animation.
        const sheetTop = window.innerHeight - (parseFloat(getComputedStyle(sheet).bottom) || 0) - sheet.offsetHeight;
        pad = Math.max(14, Math.round(els.stage.getBoundingClientRect().bottom - sheetTop + 10)) + 'px';
      }
    }
    if (pad === sheetPad) return;
    sheetPad = pad;
    els.stage.style.paddingBottom = pad;
    fitZoom();
  }

  // ---------- Selection ----------
  function select(ids, opts) {
    selection = ids.slice();
    // Selecting one member of a group selects the whole group.
    if (!opts || !opts.exact) {
      const groups = new Set(selectedEls().map((e) => e.groupId).filter(Boolean));
      if (groups.size) elements().forEach((e) => { if (e.groupId && groups.has(e.groupId) && !selection.includes(e.id)) selection.push(e.id); });
    }
    cropId = null;
    if (isPhone() && !selection.length) closeInspector();
    renderOverlay();
    renderContext();
    renderInspector();
    if (openPanel === 'layers') renderPanel();
  }

  // ---------- Pointer: move / marquee / pan / pinch ----------
  const pointers = new Map();
  let pinch = null;

  function canvasPoint(e) {
    const r = els.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom };
  }

  els.stage.addEventListener('pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const rect = els.stage.getBoundingClientRect();
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom, anchor: { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top } };
      cancelGesture();
      return;
    }
    if (e.button && e.button !== 0) return;
    if (e.target.closest('.ds-handle, .ds-rotate')) return;
    const node = e.target.closest('.badge-el');
    if (node && els.canvas.contains(node)) {
      const el = findEl(node.dataset.id);
      if (el) return startMove(e, el);
    }
    if (e.pointerType === 'mouse') startMarquee(e);
    else startPan(e);
  });
  document.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      userZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist), pinch.anchor);
    }
  });
  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
  }
  document.addEventListener('pointerup', endPointer);
  document.addEventListener('pointercancel', endPointer);

  els.stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = els.stage.getBoundingClientRect();
    userZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX - rect.left, y: e.clientY - rect.top });
  }, { passive: false });

  let activeGesture = null;
  function cancelGesture() { if (activeGesture) activeGesture(); activeGesture = null; }

  function track(onMove, onUp) {
    function move(ev) { if (!pinch) onMove(ev); }
    function up(ev) {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      activeGesture = null;
      onUp(ev);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    activeGesture = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      onUp(null, true);
    };
  }

  const throttle = (fn) => {
    let pending = false;
    return () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; fn(); });
    };
  };

  let lastTap = { id: null, time: 0 };

  function startMove(e, el) {
    e.preventDefault();
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (additive) {
      const ids = selection.includes(el.id) ? selection.filter((id) => id !== el.id) : selection.concat(el.id);
      select(ids);
      return;
    }
    const wasSelected = selection.includes(el.id);
    if (!wasSelected) select([el.id]);

    // Double-tap / double-click on your own text edits it in place.
    const now = Date.now();
    const isDouble = lastTap.id === el.id && now - lastTap.time < 400;
    lastTap = { id: el.id, time: now };
    if (isDouble && el.type === 'text' && el.field === 'custom' && !el.locked) {
      startInlineEdit(el);
      return;
    }

    const moving = selectedEls().filter((x) => !x.locked);
    if (!moving.length) return;
    const start = { x: e.clientX, y: e.clientY };
    const origins = moving.map((x) => ({ el: x, x: x.x, y: x.y }));
    const box0 = bounds(moving);
    let moved = false;
    const paint = throttle(() => { renderCanvas(); });

    track((ev) => {
      const dx = (ev.clientX - start.x) / zoom;
      const dy = (ev.clientY - start.y) / zoom;
      if (!moved && Math.hypot(dx * zoom, dy * zoom) < 3) return;
      moved = true;
      let nx = box0.x + dx;
      let ny = box0.y + dy;
      const snapped = snapBox({ x: nx, y: ny, width: box0.width, height: box0.height }, new Set(moving.map((m) => m.id)), ev.altKey);
      nx = snapped.x;
      ny = snapped.y;
      const offX = nx - box0.x;
      const offY = ny - box0.y;
      origins.forEach((o) => { o.el.x = round(o.x + offX); o.el.y = round(o.y + offY); });
      paint();
    }, (ev, cancelled) => {
      clearGuides();
      if (moved && !cancelled) commit();
      else if (moved) refresh();
    });
  }

  // Snaps a moving box to the page edges/center, other elements' edges
  // and centers (showing pink guide lines), or to the grid.
  function snapBox(box, ignore, disable) {
    clearGuides();
    if (disable) return box;
    if (snapToGrid) return { x: Math.round(box.x / GRID) * GRID, y: Math.round(box.y / GRID) * GRID };
    const tol = SNAP_PX / zoom;
    const xs = [0, doc.width / 2, doc.width];
    const ys = [0, doc.height / 2, doc.height];
    elements().forEach((e) => {
      if (ignore.has(e.id) || e.hidden) return;
      xs.push(e.x, e.x + e.width / 2, e.x + e.width);
      ys.push(e.y, e.y + e.height / 2, e.y + e.height);
    });
    const result = { x: box.x, y: box.y };
    const best = (edges, targets) => {
      let found = null;
      edges.forEach((edge, i) => targets.forEach((t) => {
        const d = t - edge;
        if (Math.abs(d) <= tol && (!found || Math.abs(d) < Math.abs(found.d))) found = { d, line: t, i };
      }));
      return found;
    };
    const sx = best([box.x, box.x + box.width / 2, box.x + box.width], xs);
    const sy = best([box.y, box.y + box.height / 2, box.y + box.height], ys);
    if (sx) { result.x = box.x + sx.d; drawGuide('v', sx.line); }
    if (sy) { result.y = box.y + sy.d; drawGuide('h', sy.line); }
    return result;
  }
  function drawGuide(dir, pos) {
    const line = h('div', { class: 'ds-guide ds-guide-' + dir });
    if (dir === 'v') line.style.left = pos * zoom + 'px';
    else line.style.top = pos * zoom + 'px';
    els.guides.appendChild(line);
  }
  function clearGuides() { els.guides.innerHTML = ''; }

  function startMarquee(e) {
    const start = canvasPoint(e);
    const stageRect = els.stage.getBoundingClientRect();
    const origin = { x: e.clientX - stageRect.left + els.stage.scrollLeft, y: e.clientY - stageRect.top + els.stage.scrollTop };
    let moved = false;
    track((ev) => {
      const cur = { x: ev.clientX - stageRect.left + els.stage.scrollLeft, y: ev.clientY - stageRect.top + els.stage.scrollTop };
      if (!moved && Math.hypot(cur.x - origin.x, cur.y - origin.y) < 4) return;
      moved = true;
      els.marquee.hidden = false;
      els.marquee.style.left = Math.min(origin.x, cur.x) + 'px';
      els.marquee.style.top = Math.min(origin.y, cur.y) + 'px';
      els.marquee.style.width = Math.abs(cur.x - origin.x) + 'px';
      els.marquee.style.height = Math.abs(cur.y - origin.y) + 'px';
    }, (ev) => {
      els.marquee.hidden = true;
      if (!moved || !ev) { if (!e.shiftKey) select([]); return; }
      const end = canvasPoint(ev);
      const r = { x1: Math.min(start.x, end.x), y1: Math.min(start.y, end.y), x2: Math.max(start.x, end.x), y2: Math.max(start.y, end.y) };
      const hit = elements().filter((el) => !el.hidden && el.x < r.x2 && el.x + el.width > r.x1 && el.y < r.y2 && el.y + el.height > r.y1).map((el) => el.id);
      select(e.shiftKey ? Array.from(new Set(selection.concat(hit))) : hit);
    });
  }

  function startPan(e) {
    const start = { x: e.clientX, y: e.clientY, left: els.stage.scrollLeft, top: els.stage.scrollTop };
    let moved = false;
    track((ev) => {
      if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) moved = true;
      els.stage.scrollLeft = start.left - (ev.clientX - start.x);
      els.stage.scrollTop = start.top - (ev.clientY - start.y);
    }, () => { if (!moved) select([]); });
  }

  // ---------- Resize / rotate ----------
  const ANCHOR = { nw: [1, 1], n: [0, 1], ne: [-1, 1], e: [-1, 0], se: [-1, -1], s: [0, -1], sw: [1, -1], w: [1, 0] };
  const DELTA = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };

  function startResize(e, el, handle) {
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    const o = { w: el.width, h: el.height, x: el.x, y: el.y, font: el.fontSize };
    const theta = ((el.rotation || 0) * Math.PI) / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const cx = o.x + o.w / 2;
    const cy = o.y + o.h / 2;
    const corner = handle.length === 2;
    // Images keep their shape from the corners; hold Shift to do the same for anything else.
    const keepRatioDefault = corner && el.type === 'image';
    let moved = false;
    const paint = throttle(() => { renderCanvas(); });
    track((ev) => {
      moved = true;
      const dx = (ev.clientX - start.x) / zoom;
      const dy = (ev.clientY - start.y) / zoom;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      let w = Math.max(MIN_SIZE, o.w + DELTA[handle][0] * lx);
      let hh = Math.max(MIN_SIZE, o.h + DELTA[handle][1] * ly);
      if (corner && (keepRatioDefault !== ev.shiftKey)) {
        const scale = Math.max(w / o.w, hh / o.h);
        w = Math.max(MIN_SIZE, o.w * scale);
        hh = Math.max(MIN_SIZE, o.h * scale);
      }
      if (snapToGrid) { w = Math.max(MIN_SIZE, Math.round(w / GRID) * GRID); hh = Math.max(MIN_SIZE, Math.round(hh / GRID) * GRID); }
      const a = ANCHOR[handle];
      const ax = cx + (a[0] * o.w / 2) * cos - (a[1] * o.h / 2) * sin;
      const ay = cy + (a[0] * o.w / 2) * sin + (a[1] * o.h / 2) * cos;
      const ox = -a[0] * w / 2;
      const oy = -a[1] * hh / 2;
      const ncx = ax + ox * cos - oy * sin;
      const ncy = ay + ox * sin + oy * cos;
      el.width = round(w);
      el.height = round(hh);
      el.x = round(ncx - w / 2);
      el.y = round(ncy - hh / 2);
      // Corner-dragging text scales the font with it, like Canva.
      if (corner && el.type === 'text' && o.font) el.fontSize = Math.max(6, Math.round(o.font * (hh / o.h)));
      paint();
      showTip(ev, Math.round(el.width) + ' × ' + Math.round(el.height));
    }, (ev, cancelled) => {
      hideTip();
      if (moved && !cancelled) commit();
    });
  }

  function startRotate(e, el) {
    e.preventDefault();
    e.stopPropagation();
    let moved = false;
    const paint = throttle(() => { renderCanvas(); });
    track((ev) => {
      moved = true;
      const r = els.canvas.getBoundingClientRect();
      const cx = r.left + (el.x + el.width / 2) * zoom;
      const cy = r.top + (el.y + el.height / 2) * zoom;
      let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      deg = ((deg % 360) + 360) % 360;
      if (deg > 180) deg -= 360;
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      else [-180, -90, 0, 90, 180].forEach((snap) => { if (Math.abs(deg - snap) < 4) deg = snap; });
      el.rotation = Math.round(deg);
      paint();
      showTip(ev, el.rotation + '°');
    }, (ev, cancelled) => {
      hideTip();
      if (moved && !cancelled) commit();
    });
  }

  let tip = null;
  function showTip(ev, text) {
    if (!tip) { tip = h('div', { class: 'ds-tip' }); document.body.appendChild(tip); }
    tip.textContent = text;
    tip.style.left = ev.clientX + 14 + 'px';
    tip.style.top = ev.clientY + 14 + 'px';
    tip.hidden = false;
  }
  function hideTip() { if (tip) tip.hidden = true; }

  function startInlineEdit(el) {
    const node = els.canvas.querySelector('.badge-el[data-id="' + CSS.escape(el.id) + '"] .badge-el-text-inner');
    if (!node) return;
    node.contentEditable = 'true';
    node.classList.add('ds-editing');
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = (keep) => {
      node.removeEventListener('blur', onBlur);
      node.removeEventListener('keydown', onKey);
      if (keep && node.textContent !== el.text) { el.text = node.textContent; commit(); } else refresh();
    };
    const onBlur = () => finish(true);
    const onKey = (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); node.blur(); }
      else if (ev.key === 'Escape') { node.removeEventListener('blur', onBlur); finish(false); }
    };
    node.addEventListener('blur', onBlur);
    node.addEventListener('keydown', onKey);
  }

  // ---------- Element actions ----------
  function addElement(el, opts) {
    el.id = el.id || newId(el.type);
    // New things land in the middle of the badge.
    if (!opts || !opts.keepPosition) {
      el.x = round((doc.width - el.width) / 2);
      el.y = round((doc.height - el.height) / 2);
    }
    elements().push(el);
    selection = [el.id];
    commit();
    if (isPhone()) closePanel();
    return el;
  }

  function addText(preset) {
    const presets = {
      heading: { text: 'Add a heading', fontSize: 28, bold: true, height: 40, width: 260, fontFamily: 'Montserrat' },
      subheading: { text: 'Add a subheading', fontSize: 18, bold: true, height: 30, width: 220, fontFamily: 'Open Sans' },
      body: { text: 'Add a little bit of body text', fontSize: 12, bold: false, height: 22, width: 220, fontFamily: 'Open Sans' },
    };
    const p = presets[preset] || presets.body;
    addElement({ type: 'text', field: 'custom', text: p.text, width: p.width, height: p.height, fontSize: p.fontSize, bold: p.bold, fontFamily: p.fontFamily, color: '#1c2530', align: 'center', valign: 'middle' });
  }

  function addStyledText(style) {
    addElement(Object.assign({ type: 'text', field: 'custom', width: 240, height: 44, align: 'center', valign: 'middle', color: '#1c2530' }, clone(style)));
  }

  function addField(field) {
    const isPrimary = field === doc.primaryField;
    addElement({ type: 'text', field, width: isPrimary ? 280 : 220, height: isPrimary ? 44 : 26, fontSize: isPrimary ? 28 : 14, bold: isPrimary, color: '#1c2530', align: 'center', valign: 'middle', fontFamily: isPrimary ? 'Montserrat' : 'Open Sans' });
  }

  function addShape(shapeType, extra) {
    const el = { type: 'shape', shapeType, width: 100, height: 100, fill: '#7ab8e6', borderColor: '#1c2530', borderWidth: 0, borderRadius: shapeType === 'roundedRect' ? 16 : 0, dash: 'solid' };
    if (shapeType === 'rectangle' || shapeType === 'roundedRect') { el.width = 140; el.height = 80; }
    if (shapeType === 'ellipse') { el.width = 140; el.height = 80; }
    if (shapeType === 'circle') el.borderRadius = 999;
    if (shapeType === 'arrow') { el.width = 120; el.height = 50; }
    if (shapeType === 'line') { el.width = 200; el.height = 6; el.fill = '#1c2530'; el.borderWidth = 3; }
    addElement(Object.assign(el, extra || {}));
  }

  function addBarcode() { addElement({ type: 'barcode', width: 250, height: 55 }); }
  // Each member's own photo when printed (blank for members without one).
  function addPhoto() { addElement({ type: 'image', field: 'photo', width: 90, height: 110, fit: 'cover', borderRadius: 8 }); }
  function addTable(field) { addElement({ type: 'table', field, width: 154, height: 145, fontSize: 8, borderColor: '#000000', headerColor: '#eaf4fd' }); }

  function addImage(src, natural) {
    const nw = (natural && natural.w) || 100;
    const nh = (natural && natural.h) || 100;
    const scale = Math.min(140 / nw, 140 / nh, 1.5);
    addElement({ type: 'image', src, width: round(nw * scale), height: round(nh * scale), naturalWidth: natural && natural.w, naturalHeight: natural && natural.h });
  }

  function probeImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function uploadImage(file, replaceEl) {
    if (!file || !/^image\//.test(file.type)) { alert('Please choose an image file.'); return; }
    if (window.shrinkImageForUpload) file = await window.shrinkImageForUpload(file);
    const form = new FormData();
    form.append('image', file);
    setStatus('Uploading image…', 'pending');
    try {
      const res = await fetch(doc.uploadUrl, { method: 'POST', headers: { Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' }, credentials: 'same-origin', body: form });
      if (res.status === 401) { setStatus('Signed out - refresh the page and sign in again', 'error'); return; }
      const data = await res.json();
      if (!data.ok) { setStatus(data.message || "Couldn't upload that image", 'error'); return; }
      const natural = await probeImage(data.url);
      setStatus('Image added', 'ok');
      if (replaceEl) {
        replaceEl.src = data.url;
        replaceEl.naturalWidth = natural && natural.w;
        replaceEl.naturalHeight = natural && natural.h;
        delete replaceEl.cropX; delete replaceEl.cropY; delete replaceEl.cropW; delete replaceEl.cropH;
        commit();
      } else addImage(data.url, natural);
      if (openPanel === 'uploads') renderPanel();
    } catch (err) {
      setStatus("Couldn't upload - check your connection", 'error');
    }
  }

  function duplicate() {
    const sel = selectedEls();
    if (!sel.length) return;
    const groupMap = {};
    const copies = sel.map((el) => {
      const c = clone(el);
      c.id = newId(el.type);
      c.locked = false;
      if (el.groupId) c.groupId = groupMap[el.groupId] || (groupMap[el.groupId] = newId('group'));
      c.x = round(clamp(el.x + 12, -el.width / 2, doc.width - el.width / 2));
      c.y = round(clamp(el.y + 12, -el.height / 2, doc.height - el.height / 2));
      return c;
    });
    copies.forEach((c) => elements().push(c));
    selection = copies.map((c) => c.id);
    commit();
  }

  function removeSelected() {
    const ids = new Set(selectedEls().filter((e) => !e.locked).map((e) => e.id));
    if (!ids.size) return;
    doc.layout.elements = elements().filter((e) => !ids.has(e.id));
    selection = [];
    commit();
  }

  function copySelected(cut) {
    const sel = selectedEls();
    if (!sel.length) return;
    clipboard = clone(sel);
    try { localStorage.setItem('designStudioClipboard', JSON.stringify(clipboard)); } catch (err) { /* private mode */ }
    if (cut) removeSelected();
    setStatus(cut ? 'Cut' : 'Copied', 'ok');
  }

  function paste() {
    let items = clipboard;
    try { items = JSON.parse(localStorage.getItem('designStudioClipboard') || 'null') || items; } catch (err) { /* ignore */ }
    if (!items || !items.length) return;
    const groupMap = {};
    const copies = items.map((el) => {
      const c = clone(el);
      c.id = newId(el.type);
      if (c.groupId) c.groupId = groupMap[c.groupId] || (groupMap[c.groupId] = newId('group'));
      c.x = round(c.x + 10);
      c.y = round(c.y + 10);
      // Member info that doesn't exist on this design becomes plain text.
      if (c.type === 'text' && c.field !== 'custom' && !doc.fields.some((f) => f.field === c.field)) { c.text = fieldLabel(c.field); c.field = 'custom'; }
      return c;
    }).filter((c) => (c.type !== 'barcode' || doc.barcode) && (c.type !== 'table' || doc.tableFields.length));
    copies.forEach((c) => elements().push(c));
    selection = copies.map((c) => c.id);
    commit();
  }

  function toggleLock() {
    const sel = selectedEls();
    if (!sel.length) return;
    const lock = !sel.every((e) => e.locked);
    sel.forEach((e) => { e.locked = lock; });
    commit();
  }

  function reorder(mode) {
    const sel = selectedEls();
    if (!sel.length) return;
    let arr = elements();
    const ids = new Set(sel.map((e) => e.id));
    if (mode === 'front') arr = arr.filter((e) => !ids.has(e.id)).concat(sel);
    else if (mode === 'back') arr = sel.concat(arr.filter((e) => !ids.has(e.id)));
    else if (mode === 'forward') {
      for (let i = arr.length - 2; i >= 0; i--) if (ids.has(arr[i].id) && !ids.has(arr[i + 1].id)) [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
    } else if (mode === 'backward') {
      for (let i = 1; i < arr.length; i++) if (ids.has(arr[i].id) && !ids.has(arr[i - 1].id)) [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]];
    }
    doc.layout.elements = arr;
    commit();
  }

  // One element lines up with the badge; several line up with each other.
  function align(mode) {
    const sel = selectedEls().filter((e) => !e.locked);
    if (!sel.length) return;
    const ref = sel.length > 1 ? bounds(sel) : { x: 0, y: 0, width: doc.width, height: doc.height };
    sel.forEach((e) => {
      if (mode === 'left') e.x = ref.x;
      if (mode === 'center') e.x = round(ref.x + (ref.width - e.width) / 2);
      if (mode === 'right') e.x = round(ref.x + ref.width - e.width);
      if (mode === 'top') e.y = ref.y;
      if (mode === 'middle') e.y = round(ref.y + (ref.height - e.height) / 2);
      if (mode === 'bottom') e.y = round(ref.y + ref.height - e.height);
    });
    commit();
  }

  function distribute(axis) {
    const sel = selectedEls().filter((e) => !e.locked);
    if (sel.length < 3) return;
    const pos = axis === 'h' ? 'x' : 'y';
    const size = axis === 'h' ? 'width' : 'height';
    sel.sort((a, b) => a[pos] - b[pos]);
    const first = sel[0];
    const last = sel[sel.length - 1];
    const total = sel.reduce((sum, e) => sum + e[size], 0);
    const gap = (last[pos] + last[size] - first[pos] - total) / (sel.length - 1);
    let cursor = first[pos];
    sel.forEach((e) => { e[pos] = round(cursor); cursor += e[size] + gap; });
    commit();
  }

  function group() {
    const sel = selectedEls();
    if (sel.length < 2) return;
    const gid = newId('group');
    sel.forEach((e) => { e.groupId = gid; });
    commit();
    setStatus('Grouped', 'ok');
  }
  function ungroup() {
    const sel = selectedEls();
    if (!sel.some((e) => e.groupId)) return;
    sel.forEach((e) => { delete e.groupId; });
    commit();
  }

  function nudge(dx, dy) {
    const sel = selectedEls().filter((e) => !e.locked);
    if (!sel.length) return;
    sel.forEach((e) => { e.x = round(e.x + dx); e.y = round(e.y + dy); });
    commit();
  }

  // Applies a change to every selected element and records one undo step.
  function update(fn, opts) {
    selectedEls().forEach(fn);
    if (opts && opts.live) { renderCanvas(); return; }
    commit();
  }

  // ---------- Starter templates ----------
  const THEMES = [
    { name: 'Sky', primary: '#2f6fae', accent: '#7ab8e6', text: '#1c2530', light: '#eef6fd' },
    { name: 'Forest', primary: '#2f6f4f', accent: '#8cc7a1', text: '#1f2d25', light: '#eef7f1' },
    { name: 'Sunset', primary: '#d9572b', accent: '#f4a259', text: '#2b1d16', light: '#fff3ea' },
    { name: 'Berry', primary: '#8e3b8a', accent: '#e08bd5', text: '#2a1a29', light: '#fbeefa' },
    { name: 'Owl', primary: '#e6a977', accent: '#4f86c6', text: '#1c2530', light: '#fdf4ec' },
    { name: 'Night', primary: '#1c2a44', accent: '#f2c94c', text: '#ffffff', light: '#1c2a44' },
  ];
  let themeIndex = 0;

  function txt(field, x, y, w, hgt, size, more) {
    return Object.assign({ id: newId('text'), type: 'text', field, x, y, width: w, height: hgt, fontSize: size, color: '#1c2530', align: 'center', valign: 'middle' }, more || {});
  }
  function rect(x, y, w, hgt, fill, more) {
    return Object.assign({ id: newId('shape'), type: 'shape', shapeType: 'rectangle', x, y, width: w, height: hgt, fill, borderWidth: 0, borderColor: '#1c2530', borderRadius: 0, dash: 'solid' }, more || {});
  }

  function secondaryFields() {
    return doc.fields.map((f) => f.field).filter((f) => f !== doc.primaryField && f !== 'barcodeValue').slice(0, 2);
  }
  function logoImage() {
    const found = Object.values(docs).flatMap((d) => d.layout.elements.concat(d.defaultLayout.elements || [])).find((e) => e.type === 'image' && e.src);
    return found ? found.src : null;
  }

  // Each starter builds a full design for the current badge from its own
  // member-info fields, sized for 336 × 216.
  const STARTERS = [
    {
      name: 'Hello',
      build(t, W, H) {
        const [s1, s2] = secondaryFields();
        const els = [
          rect(0, 0, W, 62, t.primary),
          txt('custom', 0, 4, W, 36, 30, { text: 'HELLO', bold: true, color: '#ffffff', fontFamily: 'Montserrat', letterSpacing: 4 }),
          txt('custom', 0, 38, W, 20, 12, { text: 'my name is', color: '#ffffff', fontFamily: 'Open Sans' }),
          txt(doc.primaryField, 14, 74, W - 28, 56, 36, { bold: true, fontFamily: 'Caveat', color: t.text === '#ffffff' ? '#1c2530' : t.text }),
          rect(0, H - 16, W, 16, t.primary),
        ];
        if (s1) els.push(txt(s1, 14, 132, W - 28, 22, 13, { color: '#555555' }));
        if (doc.barcode) els.push({ id: newId('barcode'), type: 'barcode', x: 68, y: 156, width: 200, height: 40 });
        else if (s2) els.push(txt(s2, 14, 156, W - 28, 22, 12, { color: '#555555' }));
        return { background: '#ffffff', elements: els };
      },
    },
    {
      name: 'Sidebar',
      build(t, W, H) {
        const [s1, s2] = secondaryFields();
        const logo = logoImage();
        const els = [rect(0, 0, 92, H, t.primary, { fillGradient: { from: t.primary, to: t.accent, angle: 180 } })];
        if (logo) els.push({ id: newId('image'), type: 'image', src: logo, x: 16, y: 16, width: 60, height: 60 });
        els.push(txt(doc.primaryField, 106, 30, W - 118, 50, 30, { bold: true, align: 'left', fontFamily: 'Montserrat', color: t.text === '#ffffff' ? '#1c2530' : t.text }));
        els.push(rect(108, 84, 40, 4, t.accent));
        if (s1) els.push(txt(s1, 106, 94, W - 118, 22, 14, { align: 'left', color: '#444444' }));
        if (s2) els.push(txt(s2, 106, 118, W - 118, 22, 12, { align: 'left', color: '#666666' }));
        if (doc.barcode) els.push({ id: newId('barcode'), type: 'barcode', x: 108, y: 150, width: 210, height: 46 });
        return { background: '#ffffff', elements: els };
      },
    },
    {
      name: 'Bold',
      build(t, W, H) {
        const [s1, s2] = secondaryFields();
        const els = [
          rect(10, 10, W - 20, H - 20, 'transparent', { shapeType: 'roundedRect', borderRadius: 14, borderWidth: 3, borderColor: t.accent }),
          txt(doc.primaryField, 20, 40, W - 40, 60, 38, { bold: true, color: '#ffffff', fontFamily: 'Lilita One', shadow: { x: 0, y: 2, blur: 4, color: 'rgba(0,0,0,0.35)' } }),
        ];
        if (s1) els.push(txt(s1, 20, 104, W - 40, 24, 15, { color: t.accent, bold: true, textCase: 'uppercase', letterSpacing: 2 }));
        if (s2) els.push(txt(s2, 20, 130, W - 40, 22, 12, { color: '#ffffff' }));
        if (doc.barcode) els.push(rect(60, 154, 216, 44, '#ffffff', { shapeType: 'roundedRect', borderRadius: 6 }), { id: newId('barcode'), type: 'barcode', x: 68, y: 157, width: 200, height: 38 });
        return { background: t.primary, backgroundGradient: { from: t.primary, to: t.text === '#ffffff' ? '#000000' : t.accent, angle: 135 }, elements: els };
      },
    },
    {
      name: 'Minimal',
      build(t, W, _H) {
        const [s1, s2] = secondaryFields();
        const els = [
          txt(doc.primaryField, 20, 50, W - 40, 50, 32, { fontFamily: 'Raleway', bold: true, color: '#1c2530', letterSpacing: 1 }),
          rect(W / 2 - 30, 104, 60, 3, t.primary),
        ];
        if (s1) els.push(txt(s1, 20, 114, W - 40, 22, 13, { color: '#555555', textCase: 'uppercase', letterSpacing: 2 }));
        if (s2) els.push(txt(s2, 20, 138, W - 40, 20, 11, { color: '#777777' }));
        if (doc.barcode) els.push({ id: newId('barcode'), type: 'barcode', x: 88, y: 164, width: 160, height: 36 });
        return { background: t.text === '#ffffff' ? '#f6f6f4' : t.light, elements: els };
      },
    },
    {
      name: 'Playful',
      build(t, W, H) {
        const [s1, s2] = secondaryFields();
        const els = [
          { id: newId('shape'), type: 'shape', shapeType: 'circle', x: -30, y: -30, width: 110, height: 110, fill: t.accent, borderWidth: 0, borderRadius: 999, opacity: 0.6 },
          { id: newId('shape'), type: 'shape', shapeType: 'circle', x: W - 70, y: H - 70, width: 110, height: 110, fill: t.primary, borderWidth: 0, borderRadius: 999, opacity: 0.5 },
          { id: newId('shape'), type: 'shape', shapeType: 'star', x: W - 46, y: 12, width: 30, height: 30, fill: '#f2c94c', borderWidth: 0 },
          rect(24, 28, W - 48, H - 56, '#ffffff', { shapeType: 'roundedRect', borderRadius: 18, shadow: { x: 0, y: 3, blur: 8, color: 'rgba(0,0,0,0.18)' } }),
          txt(doc.primaryField, 34, 44, W - 68, 50, 32, { fontFamily: 'Fredoka', bold: true, color: t.primary === '#1c2a44' ? '#1c2a44' : t.primary }),
        ];
        if (s1) els.push(txt(s1, 34, 96, W - 68, 22, 14, { fontFamily: 'Fredoka', color: '#444444' }));
        if (doc.barcode) els.push({ id: newId('barcode'), type: 'barcode', x: 78, y: 124, width: 180, height: 50 });
        else if (s2) els.push(txt(s2, 34, 122, W - 68, 22, 12, { fontFamily: 'Fredoka', color: '#666666' }));
        return { background: t.light, elements: els };
      },
    },
    {
      name: 'Banner',
      build(t, W, _H) {
        const [s1, s2] = secondaryFields();
        const logo = logoImage();
        const els = [rect(0, 0, W, 54, t.primary)];
        if (logo) els.push({ id: newId('image'), type: 'image', src: logo, x: 10, y: 5, width: 44, height: 44 });
        els.push(txt('custom', logo ? 60 : 10, 8, W - (logo ? 70 : 20), 38, 16, { text: 'Sanford Homeschoolers', bold: true, color: '#ffffff', align: logo ? 'left' : 'center', fontFamily: 'Montserrat' }));
        els.push(txt(doc.primaryField, 14, 64, W - 28, 50, 32, { bold: true, fontFamily: 'Poppins', color: t.text === '#ffffff' ? '#1c2530' : t.text }));
        if (s1) els.push(txt(s1, 14, 114, W - 28, 22, 14, { color: t.primary === '#1c2a44' ? '#1c2a44' : t.primary, bold: true }));
        if (doc.barcode) els.push({ id: newId('barcode'), type: 'barcode', x: 68, y: 146, width: 200, height: 50 });
        else if (s2) els.push(txt(s2, 14, 140, W - 28, 22, 12, { color: '#555555' }));
        return { background: '#ffffff', elements: els };
      },
    },
  ];

  // Schedule cards keep their schedule tables in every starter: a header
  // styled to match, then the tables underneath on a light background so
  // the table text stays readable.
  function scheduleStarter(base, t) {
    if (doc.key !== 'scheduleCard') return base.build(t, doc.baseWidth, doc.baseHeight);
    const W = doc.width;
    const H = doc.height;
    const dark = base.name === 'Hello' || base.name === 'Banner' || base.name === 'Bold';
    const ink = t.text === '#ffffff' ? '#1c2530' : t.text;
    const els = [];
    if (dark) els.push(rect(0, 0, W, 60, t.primary, base.name === 'Bold' ? { fillGradient: { from: t.primary, to: t.accent, angle: 90 } } : {}));
    if (base.name === 'Sidebar') els.push(rect(0, 0, 8, H, t.primary));
    if (base.name === 'Playful') {
      els.push({ id: newId('shape'), type: 'shape', shapeType: 'circle', x: -24, y: -24, width: 70, height: 70, fill: t.accent, borderWidth: 0, borderRadius: 999, opacity: 0.6 });
      els.push({ id: newId('shape'), type: 'shape', shapeType: 'star', x: W - 34, y: 8, width: 24, height: 24, fill: '#f2c94c', borderWidth: 0 });
    }
    const nameFont = { Hello: 'Montserrat', Sidebar: 'Montserrat', Bold: 'Lilita One', Minimal: 'Raleway', Playful: 'Fredoka', Banner: 'Poppins' }[base.name] || 'Montserrat';
    const left = base.name === 'Sidebar' ? 16 : 10;
    els.push(txt('name', left, 6, W - left - 10, 30, 20, { bold: true, fontFamily: nameFont, color: dark ? '#ffffff' : ink, align: base.name === 'Sidebar' ? 'left' : 'center' }));
    if (base.name === 'Minimal') els.push(rect(W / 2 - 24, 37, 48, 2, t.primary));
    els.push(txt('allergy', left, 39, W / 2 - left, 18, 9, { color: dark ? '#ffffff' : '#dc2626', align: 'left', bold: true }));
    els.push(txt('primaryParentPhone', W / 2, 39, W / 2 - 10, 18, 9, { color: dark ? '#ffffff' : ink, align: 'right' }));
    const n = doc.tableFields.length || 1;
    const colW = (W - left - 8 - (n - 1) * 6) / n;
    doc.tableFields.forEach((f, i) => {
      els.push({ id: newId('table'), type: 'table', field: f.field, x: round(left + i * (colW + 6)), y: 64, width: round(colW), height: H - 70, fontSize: 8, borderColor: '#000000', headerColor: t.light === '#1c2a44' ? '#eaf4fd' : t.light });
    });
    return { background: '#ffffff', elements: els.filter((e) => e.type !== 'text' || e.field === 'custom' || doc.fields.some((f) => f.field === e.field)) };
  }

  function applyLayout(layout) {
    if (elements().length && !confirm('Replace the current design with this one? You can undo this.')) return;
    const turned = (doc.layout.orientation === 'portrait') !== (layout.orientation === 'portrait');
    doc.layout = Object.assign({ background: '#ffffff', backgroundOpacity: 1, backgroundGradient: null }, clone(layout));
    selection = [];
    commit();
    if (turned) fitZoom();
    if (isPhone()) closePanel();
  }

  function thumb(layout, width) {
    const portrait = layout.orientation === 'portrait';
    const lw = portrait ? doc.baseHeight : doc.baseWidth;
    const lh = portrait ? doc.baseWidth : doc.baseHeight;
    const scale = width / lw;
    const wrap = h('div', { class: 'ds-thumb', style: 'width:' + width + 'px;height:' + lh * scale + 'px' });
    const inner = h('div', { class: 'badge-canvas ds-thumb-canvas', style: 'width:' + lw + 'px;height:' + lh + 'px;transform:scale(' + scale + ');background:' + Render.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient) });
    inner.innerHTML = Render.renderBadgeElements(layout.elements, doc.placeholder);
    wrap.appendChild(inner);
    setTimeout(() => {
      if (window.renderNameTagBarcodes) window.renderNameTagBarcodes(inner);
      if (window.runBadgeAutoFit) window.runBadgeAutoFit(inner);
    }, 0);
    return wrap;
  }

  // ---------- Color picker ----------
  const PALETTE = ['#000000', '#545454', '#737373', '#a6a6a6', '#d9d9d9', '#ffffff', '#e03131', '#f76707', '#f2c94c', '#2f9e44', '#1098ad', '#1c7ed6', '#4263eb', '#7048e8', '#ae3ec9', '#d6336c', '#e6a977', '#4f86c6', '#2f6f4f', '#1c2a44', '#8cc7a1', '#7ab8e6', '#f4a259', '#fff3bf'];

  function documentColors() {
    const set = new Set();
    const add = (c) => { if (c && /^#[0-9a-f]{6}$/i.test(c)) set.add(c.toLowerCase()); };
    add(doc.layout.background);
    elements().forEach((e) => { add(e.color); add(e.fill); add(e.borderColor); add(e.highlight); add(e.headerColor); add(e.accentColor); add(e.tintColor); add(e.iconColor); });
    return Array.from(set).slice(0, 10);
  }

  // A swatch grid: colors already in this design, the default palette, a
  // custom color and (where it makes sense) "none".
  function colorControl(value, onPick, opts) {
    opts = opts || {};
    const wrap = h('div', { class: 'ds-colors' });
    const swatch = (c) => h('button', {
      type: 'button',
      class: 'ds-swatch' + (String(value || '').toLowerCase() === c.toLowerCase() ? ' active' : ''),
      style: 'background:' + c,
      title: c,
      'aria-label': 'Color ' + c,
      onclick: () => onPick(c, false),
    });
    const docColors = documentColors();
    if (docColors.length) {
      wrap.appendChild(h('p', { class: 'ds-mini-label', text: 'Document colors' }));
      wrap.appendChild(h('div', { class: 'ds-swatches' }, docColors.map(swatch)));
    }
    wrap.appendChild(h('p', { class: 'ds-mini-label', text: 'Default colors' }));
    const row = h('div', { class: 'ds-swatches' }, PALETTE.map(swatch));
    const custom = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#000000', 'aria-label': 'Custom color' });
    custom.addEventListener('input', () => onPick(custom.value, true));
    custom.addEventListener('change', () => onPick(custom.value, false));
    row.appendChild(h('label', { class: 'ds-swatch ds-swatch-custom', title: 'Custom color', html: icon('plus') }, custom));
    if (opts.allowNone) row.insertBefore(h('button', { type: 'button', class: 'ds-swatch ds-swatch-none' + (!value || value === 'transparent' ? ' active' : ''), title: 'None', 'aria-label': 'No color', onclick: () => onPick('transparent', false) }), row.firstChild);
    wrap.appendChild(row);
    return wrap;
  }

  // ---------- Small form controls ----------
  function slider(label, value, min, max, step, onLive, unit) {
    const out = h('span', { class: 'ds-slider-value', text: value + (unit || '') });
    const input = h('input', { type: 'range', min, max, step, value });
    input.addEventListener('input', () => { out.textContent = input.value + (unit || ''); onLive(parseFloat(input.value), true); });
    input.addEventListener('change', () => onLive(parseFloat(input.value), false));
    return h('label', { class: 'ds-field ds-slider' }, [h('span', { class: 'ds-field-label' }, [label, out]), input]);
  }
  function numberInput(label, value, onSet, opts) {
    opts = opts || {};
    const input = h('input', { type: 'number', value: Math.round(value * 10) / 10, step: opts.step || 1, min: opts.min, max: opts.max, inputmode: 'decimal' });
    input.addEventListener('change', () => { const v = parseFloat(input.value); if (!isNaN(v)) onSet(v); });
    return h('label', { class: 'ds-field ds-number' }, [h('span', { class: 'ds-field-label', text: label }), input]);
  }
  function btn(label, onClick, opts) {
    opts = opts || {};
    return h('button', { type: 'button', class: 'ds-btn' + (opts.active ? ' active' : '') + (opts.cls ? ' ' + opts.cls : ''), title: opts.title || label, 'aria-label': opts.title || label, 'aria-pressed': opts.toggle ? String(!!opts.active) : null, html: (opts.icon ? icon(opts.icon) : '') + (opts.hideLabel ? '' : '<span>' + Render.esc(label) + '</span>'), onclick: onClick, disabled: opts.disabled });
  }
  function btnRow(buttons, cls) { return h('div', { class: 'ds-btn-row' + (cls ? ' ' + cls : '') }, buttons); }
  function checkbox(label, checked, onChange) {
    const input = h('input', { type: 'checkbox' });
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    return h('label', { class: 'ds-check' }, [input, label]);
  }

  // ---------- Left panels ----------
  const PANEL_TITLES = { templates: 'Templates', text: 'Text', elements: 'Elements', uploads: 'Uploads', background: 'Background', layers: 'Layers' };

  function setPanel(key) {
    openPanel = openPanel === key ? null : key;
    if (openPanel && isPhone()) closeInspector();
    renderPanel();
  }
  function closePanel() { openPanel = null; renderPanel(); }

  function renderPanel() {
    [els.rail, els.mobileBar].forEach((bar) => bar.querySelectorAll('[data-panel]').forEach((b) => b.classList.toggle('active', b.dataset.panel === openPanel)));
    els.panel.hidden = !openPanel;
    root.classList.toggle('ds-panel-open', !!openPanel);
    requestAnimationFrame(updateSheetSpace);
    if (!openPanel) return;
    els.panelTitle.textContent = PANEL_TITLES[openPanel];
    const body = els.panelBody;
    const scroll = body.scrollTop;
    body.innerHTML = '';
    ({ templates: panelTemplates, text: panelText, elements: panelElements, uploads: panelUploads, background: panelBackground, layers: panelLayers })[openPanel](body);
    body.scrollTop = scroll;
  }

  function panelTemplates(body) {
    if (doc.booklet) {
      body.appendChild(h('p', { class: 'ds-hint', text: 'Start this page from a design, then make it yours. Your other pages stay as they are.' }));
      const pageGrid = h('div', { class: 'ds-template-grid ds-template-grid-pages' });
      doc.pageTemplates.forEach((t) => {
        pageGrid.appendChild(h('button', { type: 'button', class: 'ds-template ds-template-portrait', 'aria-label': t.name + ' page design', onclick: () => applyLayout(t.layout) }, [thumb(t.layout, 104), h('span', { text: t.name })]));
      });
      body.appendChild(pageGrid);
      return;
    }
    body.appendChild(h('p', { class: 'ds-hint', text: 'Start from a design, then make it yours. Member info fills in for each person when you print.' }));
    body.appendChild(h('p', { class: 'ds-mini-label', text: 'Colors' }));
    body.appendChild(h('div', { class: 'ds-theme-row' }, THEMES.map((t, i) => h('button', {
      type: 'button', class: 'ds-theme' + (i === themeIndex ? ' active' : ''), title: t.name, 'aria-label': t.name + ' colors',
      html: '<span style="background:' + t.primary + '"></span><span style="background:' + t.accent + '"></span><span style="background:' + t.light + '"></span>',
      onclick: () => { themeIndex = i; renderPanel(); },
    }))));
    const grid = h('div', { class: 'ds-template-grid' });
    body.appendChild(grid);
    STARTERS.forEach((s) => {
      const layout = scheduleStarter(s, THEMES[themeIndex]);
      grid.appendChild(h('button', { type: 'button', class: 'ds-template', 'aria-label': s.name + ' template', onclick: () => applyLayout(scheduleStarter(s, THEMES[themeIndex])) }, [thumb(layout, 128), h('span', { text: s.name })]));
    });
    grid.appendChild(h('button', { type: 'button', class: 'ds-template', 'aria-label': 'Original design', onclick: () => applyLayout(doc.defaultLayout) }, [thumb(doc.defaultLayout, 128), h('span', { text: 'Original' })]));
    // Co-op ID designs in the co-op's orange and blue (public/js/coop-id-templates.js).
    if (window.CoopIdTemplates && MEMBER_TAGS.includes(doc.key)) {
      body.appendChild(h('p', { class: 'ds-mini-label', text: 'Co-op ID' }));
      const ids = h('div', { class: 'ds-template-grid' });
      window.CoopIdTemplates.DESIGNS.forEach((d) => {
        const layout = window.CoopIdTemplates.build(d.key, doc.key);
        ids.appendChild(h('button', { type: 'button', class: 'ds-template' + (d.portrait ? ' ds-template-portrait' : ''), 'aria-label': d.name + ' template', onclick: () => applyLayout(window.CoopIdTemplates.build(d.key, doc.key)) }, [thumb(layout, d.portrait ? 82 : 128), h('span', { text: d.name + (d.portrait ? ' (upright)' : '') })]));
      });
      body.appendChild(ids);
    }
  }

  const TEXT_STYLES = [
    { label: 'BIG & BOLD', style: { text: 'BIG & BOLD', fontFamily: 'Lilita One', fontSize: 30, color: '#ffffff', outline: { width: 2, color: '#1c2a44' }, shadow: { x: 0, y: 3, blur: 0, color: '#1c2a44' } } },
    { label: 'Script', style: { text: 'Welcome', fontFamily: 'Pacifico', fontSize: 26, color: '#d6336c' } },
    { label: 'LABEL', style: { text: 'VOLUNTEER', fontFamily: 'Montserrat', fontSize: 14, bold: true, color: '#ffffff', highlight: '#1c7ed6', highlightRadius: 20, letterSpacing: 3, width: 160, height: 30 } },
    { label: 'Spaced', style: { text: 'C O - O P', fontFamily: 'Raleway', fontSize: 16, color: '#545454', letterSpacing: 6, textCase: 'uppercase' } },
    { label: 'Handwritten', style: { text: 'Hi there!', fontFamily: 'Caveat', fontSize: 30, bold: true, color: '#2f6f4f' } },
    { label: 'Retro', style: { text: 'Fun Day', fontFamily: 'Righteous', fontSize: 28, color: '#f76707', shadow: { x: 2, y: 2, blur: 0, color: '#1c2530' } } },
  ];

  function panelText(body) {
    body.appendChild(h('button', { type: 'button', class: 'ds-add-text ds-add-heading', text: 'Add a heading', onclick: () => addText('heading') }));
    body.appendChild(h('button', { type: 'button', class: 'ds-add-text ds-add-subheading', text: 'Add a subheading', onclick: () => addText('subheading') }));
    body.appendChild(h('button', { type: 'button', class: 'ds-add-text ds-add-body', text: 'Add a little bit of body text', onclick: () => addText('body') }));
    if (doc.fields.length) {
      body.appendChild(h('p', { class: 'ds-mini-label', text: 'Member info (fills in for each person)' }));
      body.appendChild(h('div', { class: 'ds-chip-row' }, doc.fields.map((f) => h('button', { type: 'button', class: 'ds-chip', html: icon('user') + '<span>' + Render.esc(f.label) + '</span>', onclick: () => addField(f.field) }))));
    }
    body.appendChild(h('p', { class: 'ds-mini-label', text: 'Text styles' }));
    body.appendChild(h('div', { class: 'ds-style-grid' }, TEXT_STYLES.map((t) => {
      const s = t.style;
      const preview = 'font-family:\'' + s.fontFamily + '\',sans-serif;color:' + s.color + ';font-weight:' + (s.bold ? 700 : 400) + ';letter-spacing:' + (s.letterSpacing || 0) + 'px;' + (s.highlight ? 'background:' + s.highlight + ';border-radius:20px;padding:2px 10px;' : '') + (s.outline ? '-webkit-text-stroke:1px ' + s.outline.color + ';' : '') + (s.shadow ? 'text-shadow:' + s.shadow.x + 'px ' + s.shadow.y + 'px ' + s.shadow.blur + 'px ' + s.shadow.color + ';' : '');
      return h('button', { type: 'button', class: 'ds-style-tile', 'aria-label': 'Add ' + t.label + ' text', onclick: () => addStyledText(s) }, h('span', { style: preview, text: s.text }));
    })));
  }

  function panelElements(body) {
    body.appendChild(h('p', { class: 'ds-mini-label', text: 'Shapes' }));
    body.appendChild(h('div', { class: 'ds-shape-grid' }, doc.shapeTypes.filter((s) => s.value !== 'line').map((s) => {
      const preview = { id: 'p-' + s.value, type: 'shape', shapeType: s.value, width: 48, height: s.value === 'rectangle' || s.value === 'roundedRect' || s.value === 'ellipse' || s.value === 'arrow' ? 32 : 48, fill: '#7ab8e6', borderWidth: 0, borderRadius: s.value === 'roundedRect' ? 8 : s.value === 'circle' ? 999 : 0 };
      return h('button', { type: 'button', class: 'ds-shape-tile', title: s.label, 'aria-label': 'Add ' + s.label, onclick: () => addShape(s.value), html: '<svg viewBox="0 0 ' + preview.width + ' ' + preview.height + '" width="' + preview.width + '" height="' + preview.height + '">' + Render.shapeMarkup(preview) + '</svg>' });
    })));
    body.appendChild(h('p', { class: 'ds-mini-label', text: 'Lines' }));
    body.appendChild(h('div', { class: 'ds-shape-grid' }, [['solid', 'Line'], ['dashed', 'Dashed line'], ['dotted', 'Dotted line']].map(([dash, label]) => h('button', {
      type: 'button', class: 'ds-shape-tile', title: label, 'aria-label': 'Add ' + label,
      html: '<svg viewBox="0 0 60 12" width="60" height="12"><line x1="2" y1="6" x2="58" y2="6" stroke="#1c2530" stroke-width="3" stroke-linecap="round" ' + (dash === 'dashed' ? 'stroke-dasharray="9 6"' : dash === 'dotted' ? 'stroke-dasharray="2 6"' : '') + '/></svg>',
      onclick: () => addShape('line', { dash }),
    }))));
    if (doc.barcode || doc.tableFields.length) body.appendChild(h('p', { class: 'ds-mini-label', text: 'Member info' }));
    if (doc.barcode) body.appendChild(btn('Barcode', addBarcode, { icon: 'barcode', cls: 'ds-btn-wide' }));
    if (MEMBER_TAGS.includes(doc.key)) body.appendChild(btn('Member photo', addPhoto, { icon: 'image', cls: 'ds-btn-wide' }));
    doc.tableFields.forEach((f) => body.appendChild(btn(f.label + ' table', () => addTable(f.field), { icon: 'grid', cls: 'ds-btn-wide' })));
  }

  function knownImages() {
    const set = new Set();
    Object.values(docs).forEach((d) => d.layout.elements.concat((d.defaultLayout && d.defaultLayout.elements) || []).forEach((e) => { if (e.type === 'image' && e.src) set.add(e.src); }));
    return Array.from(set);
  }

  function panelUploads(body) {
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true });
    input.addEventListener('change', () => { const f = input.files[0]; input.value = ''; if (f) uploadImage(f); });
    body.appendChild(h('label', { class: 'primary-btn ds-upload-btn', html: icon('upload') + ' Upload an image' }, input));
    body.appendChild(h('p', { class: 'ds-hint', text: 'Or drag an image onto the badge. JPG, PNG or WebP.' }));
    const imgs = knownImages();
    if (imgs.length) {
      body.appendChild(h('p', { class: 'ds-mini-label', text: 'Your images' }));
      body.appendChild(h('div', { class: 'ds-image-grid' }, imgs.map((src) => h('button', { type: 'button', class: 'ds-image-tile', 'aria-label': 'Add this image', onclick: async () => addImage(src, await probeImage(src)) }, h('img', { src, alt: '' })))));
    }
  }

  const GRADIENTS = [
    { from: '#fdfbfb', to: '#ebedee', angle: 180 }, { from: '#a1c4fd', to: '#c2e9fb', angle: 135 }, { from: '#84fab0', to: '#8fd3f4', angle: 135 },
    { from: '#fccb90', to: '#d57eeb', angle: 135 }, { from: '#f6d365', to: '#fda085', angle: 135 }, { from: '#e0c3fc', to: '#8ec5fc', angle: 135 },
    { from: '#1c2a44', to: '#4f86c6', angle: 135 }, { from: '#2f6f4f', to: '#8cc7a1', angle: 135 },
  ];

  function setBackground(fn, live) {
    fn(doc.layout);
    if (live) { renderCanvas(); return; }
    commit();
  }

  function panelBackground(body) {
    const L = doc.layout;
    body.appendChild(colorControl(L.backgroundGradient ? null : L.background, (c, live) => setBackground((l) => { l.background = c === 'transparent' ? '#ffffff' : c; l.backgroundGradient = null; if (c === 'transparent') l.backgroundOpacity = 0; else if (l.backgroundOpacity === 0) l.backgroundOpacity = 1; }, live), { allowNone: true }));
    body.appendChild(h('p', { class: 'ds-mini-label', text: 'Gradients' }));
    body.appendChild(h('div', { class: 'ds-swatches' }, GRADIENTS.map((g) => h('button', { type: 'button', class: 'ds-swatch ds-swatch-lg', style: 'background:' + Render.gradientCss(g), 'aria-label': 'Gradient', onclick: () => setBackground((l) => { l.backgroundGradient = clone(g); }) }))));
    if (L.backgroundGradient) {
      const g = L.backgroundGradient;
      body.appendChild(h('div', { class: 'ds-grad-edit' }, [
        h('label', { class: 'ds-field' }, [h('span', { class: 'ds-field-label', text: 'From' }), colorInput(g.from, (v, live) => setBackground((l) => { l.backgroundGradient.from = v; }, live))]),
        h('label', { class: 'ds-field' }, [h('span', { class: 'ds-field-label', text: 'To' }), colorInput(g.to, (v, live) => setBackground((l) => { l.backgroundGradient.to = v; }, live))]),
        slider('Angle', g.angle || 135, 0, 360, 5, (v, live) => setBackground((l) => { l.backgroundGradient.angle = v; }, live), '°'),
        btn('Remove gradient', () => setBackground((l) => { l.backgroundGradient = null; }), { cls: 'ds-btn-wide' }),
      ]));
    }
    body.appendChild(slider('Transparency', Math.round((L.backgroundOpacity == null ? 1 : L.backgroundOpacity) * 100), 0, 100, 5, (v, live) => setBackground((l) => { l.backgroundOpacity = v / 100; }, live), '%'));
  }

  function colorInput(value, onPick) {
    const input = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#ffffff' });
    input.addEventListener('input', () => onPick(input.value, true));
    input.addEventListener('change', () => onPick(input.value, false));
    return input;
  }

  function elIcon(el) {
    return { text: 'type', shape: 'square', image: 'image', barcode: 'barcode', table: 'grid' }[el.type] || 'square';
  }

  function panelLayers(body) {
    if (!elements().length) { body.appendChild(h('p', { class: 'ds-hint', text: 'Nothing on this design yet.' })); return; }
    body.appendChild(h('p', { class: 'ds-hint', text: 'Top of the list is in front. Drag to reorder.' }));
    const list = h('ul', { class: 'ds-layers' });
    elements().slice().reverse().forEach((el) => {
      const row = h('li', { class: 'ds-layer' + (selection.includes(el.id) ? ' active' : '') + (el.hidden ? ' is-hidden' : ''), 'data-id': el.id });
      const grip = h('span', { class: 'ds-layer-grip', title: 'Drag to reorder', html: icon('menu') });
      grip.addEventListener('pointerdown', (e) => startLayerDrag(e, row, list));
      row.appendChild(grip);
      row.appendChild(h('button', { type: 'button', class: 'ds-layer-name', html: icon(elIcon(el)) + '<span>' + Render.esc(elName(el)) + '</span>' + (el.groupId ? '<em>Group</em>' : ''), onclick: (e) => select(e.shiftKey ? Array.from(new Set(selection.concat(el.id))) : [el.id], { exact: e.shiftKey }) }));
      row.appendChild(h('button', { type: 'button', class: 'ds-icon-btn', title: el.hidden ? 'Show' : 'Hide', 'aria-label': el.hidden ? 'Show' : 'Hide', html: el.hidden ? '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22"/></svg>' : '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>', onclick: () => { el.hidden = !el.hidden; commit(); } }));
      row.appendChild(h('button', { type: 'button', class: 'ds-icon-btn' + (el.locked ? ' active' : ''), title: el.locked ? 'Unlock' : 'Lock', 'aria-label': el.locked ? 'Unlock' : 'Lock', html: icon(el.locked ? 'lock' : 'unlock'), onclick: () => { el.locked = !el.locked; commit(); } }));
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  function startLayerDrag(e, row, list) {
    e.preventDefault();
    row.classList.add('dragging');
    const rows = () => Array.from(list.children);
    track((ev) => {
      const after = rows().find((r) => r !== row && ev.clientY < r.getBoundingClientRect().top + r.offsetHeight / 2);
      if (after) list.insertBefore(row, after); else list.appendChild(row);
    }, () => {
      row.classList.remove('dragging');
      const order = rows().map((r) => r.dataset.id).reverse();
      const byId = Object.fromEntries(elements().map((x) => [x.id, x]));
      const next = order.map((id) => byId[id]).filter(Boolean);
      if (next.map((x) => x.id).join() !== elements().map((x) => x.id).join()) { doc.layout.elements = next; commit(); } else renderPanel();
    });
  }

  // ---------- Details panel (right side / bottom sheet on phones) ----------
  function openInspector(section) {
    inspectorSection = section;
    if (isPhone()) closePanel();
    renderInspector();
    if (!isPhone()) {
      const target = els.inspectorBody.querySelector('[data-section="' + section + '"]');
      if (target) { target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); target.classList.add('ds-flash'); setTimeout(() => target.classList.remove('ds-flash'), 900); }
    }
  }
  function closeInspector() { inspectorSection = null; renderInspector(); }

  function section(body, key, title, children) {
    if (isPhone() && inspectorSection && inspectorSection !== key) return;
    body.appendChild(h('section', { class: 'ds-section', 'data-section': key }, [h('h3', { class: 'ds-section-title', text: title })].concat(children)));
  }

  function renderInspector() {
    const phone = isPhone();
    const sel = selectedEls();
    const show = phone ? !!(inspectorSection && (sel.length || inspectorSection === 'page')) : true;
    els.inspector.hidden = !show;
    root.classList.toggle('ds-inspector-open', show && phone);
    requestAnimationFrame(updateSheetSpace);
    if (!show) return;
    const body = els.inspectorBody;
    const scroll = body.scrollTop;
    body.innerHTML = '';
    if (cropId && findEl(cropId)) {
      els.inspectorTitle.textContent = 'Crop image';
      renderCrop(body, findEl(cropId));
      return;
    }
    if (!sel.length) {
      els.inspectorTitle.textContent = 'Design';
      inspectPage(body);
    } else if (sel.length > 1) {
      els.inspectorTitle.textContent = sel.length + ' selected';
      inspectMulti(body, sel);
    } else {
      const el = sel[0];
      els.inspectorTitle.textContent = elName(el);
      if (el.type === 'text') inspectText(body, el);
      if (el.type === 'shape') inspectShape(body, el);
      if (el.type === 'image') inspectImage(body, el);
      if (el.type === 'barcode') section(body, 'barcode', 'Barcode', [h('p', { class: 'ds-hint', text: "Shows each person's own barcode when printed." })]);
      if (el.type === 'table') inspectTable(body, el);
      inspectPosition(body, el);
    }
    body.scrollTop = phone ? 0 : scroll;
  }

  function inspectPage(body) {
    section(body, 'page', doc.booklet ? 'Page' : doc.key === 'scheduleCard' ? 'Card' : 'Badge', [
      h('p', { class: 'ds-hint', text: doc.label + ' · prints at ' + (doc.sizeLabel || '3.5 × 2.25 in') }),
      h('p', { class: 'ds-mini-label', text: 'Background' }),
      colorControl(doc.layout.backgroundGradient ? null : doc.layout.background, (c, live) => setBackground((l) => { l.background = c; l.backgroundGradient = null; if (l.backgroundOpacity === 0) l.backgroundOpacity = 1; }, live)),
      btn('More background options', () => setPanel('background'), { cls: 'ds-btn-wide', icon: 'palette' }),
      checkbox('Show grid', showGrid, (v) => { showGrid = v; els.grid.hidden = !v; renderMenuState(); }),
      checkbox('Snap to grid', snapToGrid, (v) => { snapToGrid = v; renderMenuState(); }),
      h('p', { class: 'ds-hint', text: 'Tip: click anything on the ' + (doc.booklet ? 'page' : 'badge') + ' to edit it. Shift-click or drag a box to select several.' }),
    ]);
  }

  function inspectText(body, el) {
    if (el.field === 'custom') {
      const ta = h('textarea', { class: 'ds-textarea', rows: 2 });
      ta.value = el.text || '';
      ta.addEventListener('input', () => { el.text = ta.value; renderCanvas(); });
      ta.addEventListener('change', () => commit({ render: false }));
      section(body, 'content', 'Text', [ta]);
    } else {
      const sel = h('select', { class: 'ds-select' });
      doc.fields.forEach((f) => sel.appendChild(h('option', { value: f.field, selected: f.field === el.field }, f.label)));
      sel.addEventListener('change', () => update((e) => { e.field = sel.value; }));
      section(body, 'content', 'Shows', [sel, h('p', { class: 'ds-hint', text: "Fills in with each person's own info when printed." })]);
    }

    const search = h('input', { type: 'search', class: 'ds-input', placeholder: 'Search fonts', 'aria-label': 'Search fonts' });
    const list = h('div', { class: 'ds-font-list', role: 'listbox' });
    const fill = () => {
      list.innerHTML = '';
      const q = search.value.trim().toLowerCase();
      doc.fontFamilies.filter((f) => !q || f.toLowerCase().includes(q)).forEach((f) => {
        list.appendChild(h('button', { type: 'button', role: 'option', class: 'ds-font' + ((el.fontFamily || doc.fontFamilies[0]) === f ? ' active' : ''), style: "font-family:'" + f + "',sans-serif", text: f, onclick: () => update((e) => { if (e.type === 'text') e.fontFamily = f; }) }));
      });
    };
    search.addEventListener('input', fill);
    fill();
    section(body, 'font', 'Font', [search, list,
      h('div', { class: 'ds-size-row' }, [
        btn('Smaller', () => update((e) => { e.fontSize = Math.max(6, (e.fontSize || 14) - 1); }), { icon: 'minus', hideLabel: true }),
        numberInput('Size', el.fontSize || 14, (v) => update((e) => { e.fontSize = clamp(Math.round(v), 6, 200); }), { min: 6, max: 200 }),
        btn('Bigger', () => update((e) => { e.fontSize = Math.min(200, (e.fontSize || 14) + 1); }), { icon: 'plus', hideLabel: true }),
      ]),
    ]);

    section(body, 'style', 'Style', [
      btnRow([
        btn('Bold', () => update((e) => { e.bold = !el.bold; }), { active: el.bold, toggle: true, cls: 'ds-b' }),
        btn('Italic', () => update((e) => { e.italic = !el.italic; }), { active: el.italic, toggle: true, cls: 'ds-i' }),
        btn('Underline', () => update((e) => { e.underline = !el.underline; }), { active: el.underline, toggle: true, cls: 'ds-u' }),
        btn('Strike', () => update((e) => { e.strikethrough = !el.strikethrough; }), { active: el.strikethrough, toggle: true, cls: 'ds-s' }),
      ], 'ds-btn-row-4'),
      h('p', { class: 'ds-mini-label', text: 'Align' }),
      btnRow([['left', 'align-left'], ['center', 'align-center'], ['right', 'align-right'], ['justify', 'align-justify']].map(([v, ic]) => btn('Align ' + v, () => update((e) => { e.align = v; }), { icon: ic, hideLabel: true, active: (el.align || 'center') === v })), 'ds-btn-row-4'),
      btnRow([['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']].map(([v, l]) => btn(l, () => update((e) => { e.valign = v; }), { active: (el.valign || 'middle') === v, title: 'Place text at the ' + l.toLowerCase() })), 'ds-btn-row-3'),
      h('p', { class: 'ds-mini-label', text: 'Letter case' }),
      btnRow([['none', 'Aa'], ['uppercase', 'AA'], ['lowercase', 'aa']].map(([v, l]) => btn(l, () => update((e) => { e.textCase = v; }), { active: (el.textCase || 'none') === v, title: { none: 'As typed', uppercase: 'UPPERCASE', lowercase: 'lowercase' }[v] })), 'ds-btn-row-3'),
      (el.field === 'custom' || el.field === 'description') ? checkbox('Shrink text to fit the box', el.autoFitText, (v) => update((e) => { e.autoFitText = v; })) : null,
    ].filter(Boolean));

    section(body, 'color', 'Text color', [colorControl(el.color, (c, live) => update((e) => { e.color = c; }, { live }))]);

    section(body, 'spacing', 'Spacing', [
      slider('Letter spacing', el.letterSpacing || 0, -2, 20, 0.5, (v, live) => update((e) => { e.letterSpacing = v; }, { live })),
      slider('Line spacing', el.lineHeight || 1.15, 0.8, 2.5, 0.05, (v, live) => update((e) => { e.lineHeight = v; }, { live })),
    ]);

    section(body, 'effects', 'Effects', textEffects(el));
  }

  // Effect presets plus fine controls for shadow, outline and highlight.
  function textEffects(el) {
    const presets = [
      ['None', (e) => { delete e.shadow; delete e.outline; delete e.highlight; }],
      ['Shadow', (e) => { e.shadow = { x: 2, y: 2, blur: 4, color: 'rgba(0,0,0,0.4)' }; delete e.outline; delete e.highlight; }],
      ['Lift', (e) => { e.shadow = { x: 0, y: 4, blur: 10, color: 'rgba(0,0,0,0.3)' }; delete e.outline; delete e.highlight; }],
      ['Outline', (e) => { e.outline = { width: 1.5, color: '#1c2530' }; delete e.shadow; delete e.highlight; }],
      ['Echo', (e) => { e.shadow = { x: 3, y: 3, blur: 0, color: '#f2c94c' }; delete e.outline; delete e.highlight; }],
      ['Label', (e) => { e.highlight = '#f2c94c'; e.highlightRadius = 8; delete e.shadow; delete e.outline; }],
    ];
    const out = [h('div', { class: 'ds-effect-grid' }, presets.map(([name, fn]) => {
      const sample = clone(el);
      fn(sample);
      const style = 'font-family:\'' + (el.fontFamily || 'Open Sans') + '\',sans-serif;font-weight:700;color:' + (el.color || '#1c2530') + ';' +
        (sample.shadow ? 'text-shadow:' + sample.shadow.x + 'px ' + sample.shadow.y + 'px ' + sample.shadow.blur + 'px ' + sample.shadow.color + ';' : '') +
        (sample.outline ? '-webkit-text-stroke:1px ' + sample.outline.color + ';' : '') +
        (sample.highlight ? 'background:' + sample.highlight + ';border-radius:6px;padding:0 6px;' : '');
      return h('button', { type: 'button', class: 'ds-effect', 'aria-label': name + ' effect', onclick: () => update(fn) }, [h('span', { class: 'ds-effect-sample', style, text: 'Ag' }), h('span', { text: name })]);
    }))];
    if (el.shadow) {
      out.push(h('p', { class: 'ds-mini-label', text: 'Shadow' }));
      out.push(slider('Distance', Math.round(Math.hypot(el.shadow.x || 0, el.shadow.y || 0)), 0, 20, 1, (v, live) => update((e) => { const a = Math.atan2(e.shadow.y || 1, e.shadow.x || 1); e.shadow.x = Math.round(Math.cos(a) * v * 10) / 10; e.shadow.y = Math.round(Math.sin(a) * v * 10) / 10; }, { live })));
      out.push(slider('Blur', el.shadow.blur || 0, 0, 30, 1, (v, live) => update((e) => { e.shadow.blur = v; }, { live })));
      out.push(colorControl(el.shadow.color, (c, live) => update((e) => { e.shadow.color = c; }, { live })));
    }
    if (el.outline) {
      out.push(h('p', { class: 'ds-mini-label', text: 'Outline' }));
      out.push(slider('Thickness', el.outline.width || 1, 0.5, 6, 0.5, (v, live) => update((e) => { e.outline.width = v; }, { live })));
      out.push(colorControl(el.outline.color, (c, live) => update((e) => { e.outline.color = c; }, { live })));
    }
    if (el.highlight) {
      out.push(h('p', { class: 'ds-mini-label', text: 'Label color' }));
      out.push(colorControl(el.highlight, (c, live) => update((e) => { e.highlight = c; }, { live })));
      out.push(slider('Roundness', el.highlightRadius == null ? 6 : el.highlightRadius, 0, 40, 1, (v, live) => update((e) => { e.highlightRadius = v; }, { live })));
    }
    return out;
  }

  function shadowControls(el) {
    const out = [checkbox('Drop shadow', !!el.shadow, (v) => update((e) => { if (v) e.shadow = { x: 0, y: 3, blur: 8, color: 'rgba(0,0,0,0.3)' }; else delete e.shadow; }))];
    if (el.shadow) {
      out.push(slider('Distance', el.shadow.y || 0, 0, 20, 1, (v, live) => update((e) => { e.shadow.y = v; e.shadow.x = 0; }, { live })));
      out.push(slider('Blur', el.shadow.blur || 0, 0, 30, 1, (v, live) => update((e) => { e.shadow.blur = v; }, { live })));
      out.push(colorControl(el.shadow.color, (c, live) => update((e) => { e.shadow.color = c; }, { live })));
    }
    return out;
  }

  function inspectShape(body, el) {
    const type = el.shapeType || 'rectangle';
    const isLine = type === 'line';
    section(body, 'shape', 'Shape', [h('div', { class: 'ds-shape-grid ds-shape-grid-sm' }, doc.shapeTypes.filter((s) => (s.value === 'line') === isLine).map((s) => {
      const p = { id: 'i-' + s.value, type: 'shape', shapeType: s.value, width: 30, height: s.value === 'line' ? 10 : 30, fill: '#a6a6a6', borderWidth: s.value === 'line' ? 3 : 0, borderRadius: s.value === 'circle' ? 999 : s.value === 'roundedRect' ? 6 : 0 };
      return h('button', { type: 'button', class: 'ds-shape-tile' + (type === s.value ? ' active' : ''), title: s.label, 'aria-label': s.label, html: '<svg viewBox="0 0 30 ' + p.height + '" width="30" height="' + p.height + '">' + Render.shapeMarkup(p) + '</svg>', onclick: () => update((e) => { e.shapeType = s.value; if (s.value === 'circle') e.borderRadius = 999; else if (e.borderRadius >= 999) e.borderRadius = 0; if (s.value === 'roundedRect' && !e.borderRadius) e.borderRadius = 14; }) });
    }))]);
    if (!isLine) {
      const fillKids = [colorControl(el.fillGradient ? null : el.fill, (c, live) => update((e) => { e.fill = c; delete e.fillGradient; }, { live }), { allowNone: true }),
        checkbox('Gradient fill', !!el.fillGradient, (v) => update((e) => { if (v) e.fillGradient = { from: e.fill && e.fill !== 'transparent' ? e.fill : '#7ab8e6', to: '#ffffff', angle: 135 }; else delete e.fillGradient; }))];
      if (el.fillGradient) {
        fillKids.push(h('div', { class: 'ds-grad-edit' }, [
          h('label', { class: 'ds-field' }, [h('span', { class: 'ds-field-label', text: 'From' }), colorInput(el.fillGradient.from, (v, live) => update((e) => { e.fillGradient.from = v; }, { live }))]),
          h('label', { class: 'ds-field' }, [h('span', { class: 'ds-field-label', text: 'To' }), colorInput(el.fillGradient.to, (v, live) => update((e) => { e.fillGradient.to = v; }, { live }))]),
          slider('Angle', el.fillGradient.angle || 135, 0, 360, 5, (v, live) => update((e) => { e.fillGradient.angle = v; }, { live }), '°'),
        ]));
      }
      section(body, 'fill', 'Fill', fillKids);
    }
    const borderKids = [
      slider(isLine ? 'Thickness' : 'Border width', el.borderWidth || 0, 0, 20, 1, (v, live) => update((e) => { e.borderWidth = v; }, { live })),
      colorControl(isLine ? (el.fill && el.fill !== 'transparent' ? el.fill : el.borderColor) : el.borderColor, (c, live) => update((e) => { if (isLine) e.fill = c; else e.borderColor = c; }, { live })),
      h('p', { class: 'ds-mini-label', text: 'Style' }),
      btnRow([['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']].map(([v, l]) => btn(l, () => update((e) => { e.dash = v; }), { active: (el.dash || 'solid') === v })), 'ds-btn-row-3'),
    ];
    if (type === 'rectangle' || type === 'roundedRect') borderKids.push(slider('Corner rounding', el.borderRadius || 0, 0, 100, 1, (v, live) => update((e) => { e.borderRadius = v; e.shapeType = v > 0 ? 'roundedRect' : 'rectangle'; }, { live })));
    section(body, 'border', isLine ? 'Line' : 'Border', borderKids);
    section(body, 'effects', 'Effects', shadowControls(el));
  }

  const FILTER_PRESETS = [
    ['Original', {}],
    ['Black & white', { grayscale: 100 }],
    ['Sepia', { sepia: 80 }],
    ['Vivid', { saturate: 150, contrast: 110 }],
    ['Fade', { contrast: 80, brightness: 115, saturate: 80 }],
    ['Bright', { brightness: 125 }],
    ['Dramatic', { contrast: 140, saturate: 120, brightness: 95 }],
    ['Soft', { blur: 1, brightness: 108 }],
  ];

  function inspectImage(body, el) {
    const replace = h('input', { type: 'file', accept: 'image/*', hidden: true });
    replace.addEventListener('change', () => { const f = replace.files[0]; replace.value = ''; if (f) uploadImage(f, el); });
    section(body, 'image', 'Image', [
      btnRow([
        btn('Crop', () => { cropId = el.id; inspectorSection = 'crop'; renderOverlay(); renderInspector(); renderContext(); }, { icon: 'crop' }),
        h('label', { class: 'ds-btn', html: icon('refresh') + '<span>Replace</span>' }, replace),
      ], 'ds-btn-row-2'),
      h('p', { class: 'ds-mini-label', text: 'Fit in box' }),
      btnRow([['contain', 'Whole image'], ['cover', 'Fill box']].map(([v, l]) => btn(l, () => update((e) => { e.fit = v; }), { active: (el.fit || 'contain') === v })), 'ds-btn-row-2'),
    ]);
    const f = el.filters || {};
    section(body, 'filters', 'Filters', [
      h('div', { class: 'ds-filter-grid' }, FILTER_PRESETS.map(([name, vals]) => {
        const css = Object.entries(vals).map(([k, v]) => (k === 'blur' ? 'blur(' + v + 'px)' : k + '(' + v + '%)')).join(' ');
        return h('button', { type: 'button', class: 'ds-filter', 'aria-label': name, onclick: () => update((e) => { e.filters = clone(vals); }) }, [h('img', { src: el.src, alt: '', style: css ? 'filter:' + css : '' }), h('span', { text: name })]);
      })),
      slider('Brightness', f.brightness == null ? 100 : f.brightness, 0, 200, 5, (v, live) => update((e) => { e.filters = Object.assign({}, e.filters, { brightness: v }); }, { live }), '%'),
      slider('Contrast', f.contrast == null ? 100 : f.contrast, 0, 200, 5, (v, live) => update((e) => { e.filters = Object.assign({}, e.filters, { contrast: v }); }, { live }), '%'),
      slider('Saturation', f.saturate == null ? 100 : f.saturate, 0, 200, 5, (v, live) => update((e) => { e.filters = Object.assign({}, e.filters, { saturate: v }); }, { live }), '%'),
      slider('Blur', f.blur || 0, 0, 10, 0.5, (v, live) => update((e) => { e.filters = Object.assign({}, e.filters, { blur: v }); }, { live }), 'px'),
    ]);
    section(body, 'corners', 'Corners & border', [
      slider('Corner rounding', el.borderRadius >= 999 ? 100 : el.borderRadius || 0, 0, 100, 1, (v, live) => update((e) => { e.borderRadius = v; }, { live })),
      btn('Make it a circle', () => update((e) => { e.borderRadius = 999; const s = Math.min(e.width, e.height); e.width = s; e.height = s; e.fit = 'cover'; }), { icon: 'circle', cls: 'ds-btn-wide' }),
      slider('Border width', el.borderWidth || 0, 0, 12, 1, (v, live) => update((e) => { e.borderWidth = v; }, { live })),
      el.borderWidth ? colorControl(el.borderColor, (c, live) => update((e) => { e.borderColor = c; }, { live })) : null,
    ].filter(Boolean));
    section(body, 'effects', 'Effects', shadowControls(el));
  }

  function inspectTable(body, el) {
    const dayButtons = btnRow(doc.tableFields.map((f) => btn(f.label.replace(' Schedule', ''), () => update((e) => {
      e.field = f.field;
      if (e.tableStyle === 'cards') e.dayLabel = f.label.replace(' Schedule', '');
    }), { active: el.field === f.field })), 'ds-btn-row-2');
    // The schedule card's day panels (tableStyle 'cards' - a real
    // request: "look like this but with orange and blue"): the badge,
    // titles and number circles color, and the panel color.
    if (el.tableStyle === 'cards') {
      section(body, 'table', 'Schedule table', [
        h('p', { class: 'ds-mini-label', text: 'Day' }),
        dayButtons,
        slider('Font size', el.fontSize || 7, 5, 14, 0.5, (v, live) => update((e) => { e.fontSize = v; }, { live })),
        h('p', { class: 'ds-mini-label', text: 'Accent color' }),
        colorControl(el.accentColor || '#1f5fa8', (c, live) => update((e) => { e.accentColor = c; }, { live })),
        h('p', { class: 'ds-mini-label', text: 'Panel color' }),
        colorControl(el.tintColor || '#e8f0fa', (c, live) => update((e) => { e.tintColor = c; }, { live })),
      ]);
      return;
    }
    section(body, 'table', 'Schedule table', [
      h('p', { class: 'ds-mini-label', text: 'Day' }),
      dayButtons,
      slider('Font size', el.fontSize || 8, 6, 16, 1, (v, live) => update((e) => { e.fontSize = v; }, { live })),
      h('p', { class: 'ds-mini-label', text: 'Grid lines' }),
      colorControl(el.borderColor || '#000000', (c, live) => update((e) => { e.borderColor = c; }, { live })),
      h('p', { class: 'ds-mini-label', text: 'Header background' }),
      colorControl(el.headerColor || '#eaf4fd', (c, live) => update((e) => { e.headerColor = c; }, { live })),
    ]);
  }

  function arrangeControls(multi) {
    return [
      h('p', { class: 'ds-mini-label', text: multi ? 'Align to each other' : 'Align on badge' }),
      btnRow([['left', 'align-left', 'Left'], ['center', 'align-center', 'Center'], ['right', 'align-right', 'Right']].map(([m, ic, l]) => btn(l, () => align(m), { icon: ic })), 'ds-btn-row-3'),
      btnRow([['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']].map(([m, l]) => btn(l, () => align(m))), 'ds-btn-row-3'),
      multi ? btnRow([btn('Space across', () => distribute('h'), { disabled: selection.length < 3 }), btn('Space down', () => distribute('v'), { disabled: selection.length < 3 })], 'ds-btn-row-2') : null,
      h('p', { class: 'ds-mini-label', text: 'Layer' }),
      btnRow([btn('To front', () => reorder('front')), btn('Forward', () => reorder('forward')), btn('Backward', () => reorder('backward')), btn('To back', () => reorder('back'))], 'ds-btn-row-4'),
    ].filter(Boolean);
  }

  function actionControls() {
    const sel = selectedEls();
    const locked = sel.length && sel.every((e) => e.locked);
    return btnRow([
      btn('Duplicate', duplicate, { icon: 'copy' }),
      btn(locked ? 'Unlock' : 'Lock', toggleLock, { icon: locked ? 'unlock' : 'lock', active: locked }),
      btn('Delete', removeSelected, { icon: 'trash', cls: 'ds-danger', disabled: locked }),
    ], 'ds-btn-row-3');
  }

  function inspectPosition(body, el) {
    const set = (key) => (v) => update((e) => { e[key] = key === 'width' || key === 'height' ? Math.max(MIN_SIZE, v) : v; });
    section(body, 'position', 'Position', [
      h('div', { class: 'ds-grid-2' }, [numberInput('X', el.x, set('x')), numberInput('Y', el.y, set('y')), numberInput('Width', el.width, set('width'), { min: MIN_SIZE }), numberInput('Height', el.height, set('height'), { min: MIN_SIZE })]),
      slider('Rotation', el.rotation || 0, -180, 180, 1, (v, live) => update((e) => { e.rotation = v; }, { live }), '°'),
      slider('Transparency', Math.round((el.opacity == null ? 1 : el.opacity) * 100), 0, 100, 5, (v, live) => update((e) => { e.opacity = Math.max(0.05, v / 100); }, { live }), '%'),
      el.type === 'image' || el.type === 'shape' ? btnRow([btn('Flip across', () => update((e) => { e.flipH = !e.flipH; }), { active: el.flipH }), btn('Flip up/down', () => update((e) => { e.flipV = !e.flipV; }), { active: el.flipV })], 'ds-btn-row-2') : null,
    ].concat(arrangeControls(false)).concat([actionControls()]).filter(Boolean));
  }

  function inspectMulti(body, sel) {
    const grouped = sel.every((e) => e.groupId && e.groupId === sel[0].groupId);
    section(body, 'arrange', 'Arrange', arrangeControls(true).concat([
      btnRow([grouped ? btn('Ungroup', ungroup, { icon: 'unlink' }) : btn('Group', group, { icon: 'link' })], 'ds-btn-row-1'),
      slider('Transparency', Math.round((sel[0].opacity == null ? 1 : sel[0].opacity) * 100), 0, 100, 5, (v, live) => update((e) => { e.opacity = Math.max(0.05, v / 100); }, { live }), '%'),
      actionControls(),
    ]));
  }

  // ---------- Crop ----------
  function renderCrop(body, el) {
    const frameW = Math.min(280, body.clientWidth - 8 || 280);
    const aspect = el.width / el.height;
    const frameH = frameW / aspect;
    const frame = h('div', { class: 'ds-crop-frame', style: 'width:' + frameW + 'px;height:' + frameH + 'px' });
    const preview = h('img', { class: 'ds-crop-img', alt: '' });
    frame.appendChild(preview);
    const zoomInput = h('input', { type: 'range', min: 1, max: 4, step: 0.05, value: 1, 'aria-label': 'Zoom image' });
    body.appendChild(h('p', { class: 'ds-hint', text: 'Drag the picture to move it, and use the slider to zoom in.' }));
    body.appendChild(frame);
    body.appendChild(h('label', { class: 'ds-field ds-slider' }, [h('span', { class: 'ds-field-label', text: 'Zoom' }), zoomInput]));
    const done = h('button', { type: 'button', class: 'primary-btn', text: 'Done' });
    const cancel = h('button', { type: 'button', class: 'btn-secondary', text: 'Cancel' });
    const reset = h('button', { type: 'button', class: 'btn-secondary', text: 'Reset' });
    body.appendChild(h('div', { class: 'ds-crop-actions' }, [reset, cancel, done]));
    const endCrop = () => { cropId = null; inspectorSection = isPhone() ? null : inspectorSection; renderOverlay(); renderInspector(); renderContext(); };
    cancel.addEventListener('click', endCrop);
    reset.addEventListener('click', () => { delete el.cropX; delete el.cropY; delete el.cropW; delete el.cropH; cropId = null; commit(); });
    const img = new Image();
    img.onload = () => {
      const nw = el.naturalWidth || img.naturalWidth;
      const nh = el.naturalHeight || img.naturalHeight;
      let fitW;
      let fitH;
      if (nw / nh > aspect) { fitH = nh; fitW = nh * aspect; } else { fitW = nw; fitH = nw / aspect; }
      let z = el.cropW ? clamp(fitW / el.cropW, 1, 4) : 1;
      let cw = fitW / z;
      let ch = fitH / z;
      let cx = el.cropW ? el.cropX : (nw - cw) / 2;
      let cy = el.cropW ? el.cropY : (nh - ch) / 2;
      let scale = frameW / cw;
      zoomInput.value = z;
      const paint = () => {
        cw = fitW / z; ch = fitH / z;
        cx = clamp(cx, 0, Math.max(0, nw - cw)); cy = clamp(cy, 0, Math.max(0, nh - ch));
        scale = frameW / cw;
        Object.assign(preview.style, { width: nw * scale + 'px', height: nh * scale + 'px', left: -cx * scale + 'px', top: -cy * scale + 'px' });
      };
      preview.src = el.src;
      paint();
      zoomInput.addEventListener('input', () => { const mx = cx + cw / 2; const my = cy + ch / 2; z = parseFloat(zoomInput.value); cw = fitW / z; ch = fitH / z; cx = mx - cw / 2; cy = my - ch / 2; paint(); });
      frame.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const s = { x: e.clientX, y: e.clientY, cx, cy };
        track((ev) => { cx = s.cx - (ev.clientX - s.x) / scale; cy = s.cy - (ev.clientY - s.y) / scale; paint(); }, () => {});
      });
      done.addEventListener('click', () => {
        Object.assign(el, { naturalWidth: nw, naturalHeight: nh, cropX: cx, cropY: cy, cropW: cw, cropH: ch });
        cropId = null;
        if (isPhone()) inspectorSection = null;
        commit();
      });
    };
    img.src = el.src;
  }

  // ---------- Toolbar for the selection ----------
  function ctxBtn(label, onClick, opts) {
    opts = opts || {};
    return h('button', { type: 'button', class: 'ds-ctx-btn' + (opts.active ? ' active' : '') + (opts.cls ? ' ' + opts.cls : ''), title: opts.title || label, 'aria-label': opts.title || label, html: opts.html || ((opts.icon ? icon(opts.icon) : '') + (opts.hideLabel ? '' : '<span>' + Render.esc(label) + '</span>')), onclick: onClick, disabled: opts.disabled });
  }
  function sep() { return h('span', { class: 'ds-ctx-sep', 'aria-hidden': 'true' }); }

  function renderContext() {
    const bar = els.context;
    bar.innerHTML = '';
    const sel = selectedEls();
    root.classList.toggle('ds-has-selection', sel.length > 0);
    if (cropId) {
      bar.appendChild(ctxBtn('Cropping - finish in the panel', () => openInspector('crop'), { icon: 'crop' }));
      return;
    }
    if (!sel.length) {
      bar.appendChild(ctxBtn('Background', () => setPanel('background'), { html: '<span class="ds-ctx-swatch" style="background:' + Render.backgroundCss(doc.layout.background, 1, doc.layout.backgroundGradient) + '"></span><span>Background</span>' }));
      bar.appendChild(ctxBtn('Templates', () => setPanel('templates'), { icon: 'grid' }));
      bar.appendChild(ctxBtn('Add text', () => setPanel('text'), { icon: 'type' }));
      return;
    }
    const el = sel.length === 1 ? sel[0] : null;
    const open = (s) => () => openInspector(s);
    if (el && el.type === 'text') {
      bar.appendChild(ctxBtn(el.fontFamily || 'Font', open('font'), { cls: 'ds-ctx-font', html: '<span style="font-family:\'' + Render.esc(el.fontFamily || 'Open Sans') + '\',sans-serif">' + Render.esc(el.fontFamily || 'Open Sans') + '</span>' + icon('chevron-down') }));
      bar.appendChild(h('div', { class: 'ds-ctx-size' }, [
        ctxBtn('Smaller text', () => update((e) => { e.fontSize = Math.max(6, (e.fontSize || 14) - 1); }), { icon: 'minus', hideLabel: true }),
        ctxBtn(String(el.fontSize || 14), open('font'), { title: 'Font size', cls: 'ds-ctx-num' }),
        ctxBtn('Bigger text', () => update((e) => { e.fontSize = Math.min(200, (e.fontSize || 14) + 1); }), { icon: 'plus', hideLabel: true }),
      ]));
      bar.appendChild(ctxBtn('Text color', open('color'), { html: '<span class="ds-ctx-a" style="border-color:' + Render.esc(Render.safeColor(el.color, '#1c2530')) + '">A</span>' }));
      bar.appendChild(ctxBtn('Bold', () => update((e) => { e.bold = !el.bold; }), { active: el.bold, html: '<b>B</b>' }));
      bar.appendChild(ctxBtn('Italic', () => update((e) => { e.italic = !el.italic; }), { active: el.italic, html: '<i>I</i>' }));
      bar.appendChild(ctxBtn('Underline', () => update((e) => { e.underline = !el.underline; }), { active: el.underline, html: '<u>U</u>' }));
      const order = ['left', 'center', 'right', 'justify'];
      const cur = el.align || 'center';
      bar.appendChild(ctxBtn('Text alignment', () => update((e) => { e.align = order[(order.indexOf(cur) + 1) % order.length]; }), { icon: 'align-' + cur, hideLabel: true }));
      bar.appendChild(ctxBtn('Spacing', open('spacing'), { icon: 'sliders' }));
      bar.appendChild(ctxBtn('Effects', open('effects'), { icon: 'smile' }));
    } else if (el && el.type === 'shape') {
      const swatch = el.fillGradient ? Render.gradientCss(el.fillGradient) : el.fill && el.fill !== 'transparent' ? Render.safeColor(el.fill, '#ffffff') : 'transparent';
      if ((el.shapeType || 'rectangle') !== 'line') bar.appendChild(ctxBtn('Fill color', open('fill'), { html: '<span class="ds-ctx-swatch' + (swatch === 'transparent' ? ' ds-swatch-none' : '') + '" style="background:' + swatch + '"></span><span>Color</span>' }));
      bar.appendChild(ctxBtn((el.shapeType || '') === 'line' ? 'Line' : 'Border', open('border'), { icon: 'edit' }));
      bar.appendChild(ctxBtn('Shape', open('shape'), { icon: 'triangle' }));
      bar.appendChild(ctxBtn('Effects', open('effects'), { icon: 'smile' }));
    } else if (el && el.type === 'image') {
      bar.appendChild(ctxBtn('Crop', () => { cropId = el.id; openInspector('crop'); renderOverlay(); renderContext(); }, { icon: 'crop' }));
      bar.appendChild(ctxBtn('Filters', open('filters'), { icon: 'sliders' }));
      bar.appendChild(ctxBtn('Corners', open('corners'), { icon: 'rounded-square' }));
      bar.appendChild(ctxBtn('Effects', open('effects'), { icon: 'smile' }));
      bar.appendChild(ctxBtn('Replace', open('image'), { icon: 'refresh' }));
    } else if (el && el.type === 'table') {
      bar.appendChild(ctxBtn('Table', open('table'), { icon: 'grid' }));
    } else if (sel.length > 1) {
      bar.appendChild(ctxBtn('Align', open('arrange'), { icon: 'align-center' }));
      const grouped = sel.every((e) => e.groupId && e.groupId === sel[0].groupId);
      bar.appendChild(grouped ? ctxBtn('Ungroup', ungroup, { icon: 'unlink' }) : ctxBtn('Group', group, { icon: 'link' }));
    }
    bar.appendChild(sep());
    if (el) bar.appendChild(ctxBtn('Position', open('position'), { icon: 'maximize' }));
    const locked = sel.every((e) => e.locked);
    bar.appendChild(ctxBtn('Duplicate', duplicate, { icon: 'copy', hideLabel: true }));
    bar.appendChild(ctxBtn(locked ? 'Unlock' : 'Lock', toggleLock, { icon: locked ? 'unlock' : 'lock', hideLabel: true, active: locked }));
    bar.appendChild(ctxBtn('Delete', removeSelected, { icon: 'trash', hideLabel: true, cls: 'ds-danger', disabled: locked }));
  }

  // ---------- Menu ----------
  function renderMenuState() {
    els.moreMenu.querySelector('[data-action="toggle-grid"] span').textContent = showGrid ? 'Hide grid' : 'Show grid';
    els.moreMenu.querySelector('[data-action="toggle-snap"] span').textContent = snapToGrid ? 'Turn off snap to grid' : 'Snap to grid';
    els.grid.hidden = !showGrid;
  }

  function closeMenu() { els.moreMenu.hidden = true; els.moreBtn.setAttribute('aria-expanded', 'false'); }
  els.moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.moreMenu.hidden = !els.moreMenu.hidden;
    els.moreBtn.setAttribute('aria-expanded', String(!els.moreMenu.hidden));
  });
  document.addEventListener('click', (e) => { if (!els.moreMenu.hidden && !e.target.closest('.ds-menu-wrap')) closeMenu(); });

  els.moreMenu.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]');
    if (!action) return;
    closeMenu();
    const a = action.dataset.action;
    if (a === 'toggle-grid') { showGrid = !showGrid; renderMenuState(); }
    if (a === 'toggle-snap') { snapToGrid = !snapToGrid; renderMenuState(); }
    if (a === 'shortcuts' && els.shortcuts.showModal) els.shortcuts.showModal();
    if (a === 'reset') {
      if (!confirm('Go back to the original ' + doc.label.toLowerCase() + ' design? You can undo this.')) return;
      doc.layout = clone(doc.defaultLayout);
      selection = [];
      commit();
    }
    if (a === 'copy-all') copyToAllNameTags();
    if (a.indexOf('page-') === 0) bookletPageAction(a.slice(5));
  });

  // Add, copy, move or delete a booklet page, then reopen on the result.
  async function bookletPageAction(action) {
    if (!doc.booklet || !bookletSeed) return;
    if (action === 'delete' && !confirm('Delete ' + doc.label + '? This cannot be undone.')) return;
    for (const d of Object.values(docs)) {
      if (d.dirty && !(await saveDoc(d))) return;
    }
    setStatus('Updating pages…', 'pending');
    const data = await postJson(bookletSeed.basePath + '/pages/' + doc.pageId + '/action', { action });
    if (!data.ok) { setStatus("Couldn't change the pages - try again", 'error'); return; }
    window.location.href = bookletSeed.basePath + '?page=' + data.pageId + '&open=1';
  }

  async function copyToAllNameTags() {
    const others = MEMBER_TAGS.filter((k) => k !== doc.key && docs[k]);
    if (!others.length) return;
    if (!confirm('Copy this design to the ' + others.map((k) => docs[k].label).join(' and ') + '? Their current designs will be replaced.')) return;
    if (!(await saveDoc(doc))) return;
    let ok = true;
    for (const k of others) {
      const target = docs[k];
      target.layout = clone(doc.layout);
      target.history = [clone(target.layout)];
      target.historyIndex = 0;
      target.dirty = true;
      ok = (await saveDoc(target)) && ok;
    }
    setStatus(ok ? 'Copied to all name tags' : "Couldn't copy to every name tag", ok ? 'ok' : 'error');
  }

  // ---------- Switching designs ----------
  async function switchDoc(key) {
    if (!docs[key] || docs[key] === doc) return;
    if (doc.dirty) saveDoc(doc);
    doc = docs[key];
    selection = [];
    cropId = null;
    inspectorSection = null;
    els.docSelect.value = key;
    els.copyAll.hidden = !MEMBER_TAGS.includes(key) || MEMBER_TAGS.filter((k) => docs[k]).length < 2;
    refreshHistory();
    setStatus(doc.dirty ? 'Unsaved changes' : '', doc.dirty ? 'pending' : '');
    fitZoom();
    refresh();
    renderPanel();
    renderLaunchPreview();
    if (doc.sizeLabel) els.sizeLabel.textContent = doc.sizeLabel;
    try { sessionStorage.setItem('designStudioDoc', key); } catch (err) { /* ignore */ }
  }
  els.docSelect.addEventListener('change', () => switchDoc(els.docSelect.value));

  // ---------- Keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (!root.offsetParent && !root.classList.contains('ds-fullscreen')) return;
    if (els.shell.hidden) return;
    const t = document.activeElement;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); saveDoc(doc); return; }
    if (typing) return;
    if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
    else if (mod && k === 'c') { if (selection.length) { e.preventDefault(); copySelected(false); } }
    else if (mod && k === 'x') { if (selection.length) { e.preventDefault(); copySelected(true); } }
    else if (mod && k === 'v') { e.preventDefault(); paste(); }
    else if (mod && k === 'd') { if (selection.length) { e.preventDefault(); duplicate(); } }
    else if (mod && k === 'a') { e.preventDefault(); select(elements().filter((x) => !x.hidden).map((x) => x.id), { exact: true }); }
    else if (mod && k === 'g') { e.preventDefault(); if (e.shiftKey) ungroup(); else group(); }
    else if (mod && e.key === ']') { e.preventDefault(); reorder(e.shiftKey ? 'front' : 'forward'); }
    else if (mod && e.key === '[') { e.preventDefault(); reorder(e.shiftKey ? 'back' : 'backward'); }
    else if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); userZoom(zoom * 1.2); }
    else if (mod && e.key === '-') { e.preventDefault(); userZoom(zoom / 1.2); }
    else if (mod && e.key === '0') { e.preventDefault(); fitZoom(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selection.length) { e.preventDefault(); removeSelected(); }
    else if (e.key === 'Escape') { if (cropId) { cropId = null; refresh(); } else if (selection.length) select([]); else if (openPanel) closePanel(); }
    else if (e.key.startsWith('Arrow') && selection.length) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudge(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
    }
  });

  // ---------- Drag an image file onto the badge ----------
  els.workspace.addEventListener('dragover', (e) => { if (Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); root.classList.add('ds-drop'); } });
  els.workspace.addEventListener('dragleave', (e) => { if (!els.workspace.contains(e.relatedTarget)) root.classList.remove('ds-drop'); });
  els.workspace.addEventListener('drop', (e) => {
    e.preventDefault();
    root.classList.remove('ds-drop');
    const file = Array.from(e.dataTransfer.files || []).find((f) => /^image\//.test(f.type));
    if (file) uploadImage(file);
  });

  // ---------- Toolbar wiring ----------
  els.mobileBar.innerHTML = els.rail.innerHTML;
  [els.rail, els.mobileBar].forEach((bar) => bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-panel]');
    if (b) setPanel(b.dataset.panel);
  }));
  root.addEventListener('click', (e) => {
    const c = e.target.closest('[data-close]');
    if (!c) return;
    if (c.dataset.close === 'panel') closePanel();
    else { closeInspector(); if (cropId) { cropId = null; renderOverlay(); renderContext(); } }
  });
  els.undo.addEventListener('click', undo);
  els.redo.addEventListener('click', redo);
  els.saveBtn.addEventListener('click', () => saveDoc(doc).then((ok) => { if (ok) setStatus('All changes saved', 'ok'); }));
  els.zoomIn.addEventListener('click', () => userZoom(zoom * 1.2));
  els.zoomOut.addEventListener('click', () => userZoom(zoom / 1.2));
  els.zoomFit.addEventListener('click', fitZoom);
  els.zoomRange.addEventListener('input', () => userZoom(parseInt(els.zoomRange.value, 10) / 100));

  // ---------- Full screen (always on phones, optional on desktop) ----------
  function renderLaunchPreview() {
    els.launchPreview.innerHTML = '';
    els.launchPreview.appendChild(thumb(doc.layout, Math.min(300, (els.launch.clientWidth || 320) - 20)));
  }
  function enterStudio() {
    root.classList.add('ds-fullscreen');
    document.body.classList.add('ds-no-scroll');
    els.shell.hidden = false;
    els.launch.hidden = true;
    requestAnimationFrame(() => { fitZoom(); refresh(); });
  }
  function leaveStudio() {
    if (doc.dirty) saveDoc(doc);
    root.classList.remove('ds-fullscreen');
    document.body.classList.remove('ds-no-scroll');
    select([]);
    closePanel();
    layoutForScreen();
  }
  els.launchBtn.addEventListener('click', enterStudio);
  els.exitBtn.addEventListener('click', () => {
    if (isPhone()) leaveStudio();
    else if (root.classList.contains('ds-fullscreen')) leaveStudio();
    else enterStudio();
  });

  function layoutForScreen() {
    const phone = isPhone();
    const full = root.classList.contains('ds-fullscreen');
    els.shell.hidden = phone && !full;
    els.launch.hidden = !phone || full;
    els.exitBtn.title = phone || full ? 'Close designer' : 'Full screen';
    els.exitBtn.setAttribute('aria-label', els.exitBtn.title);
    els.exitBtn.innerHTML = icon(phone || full ? 'x-circle' : 'maximize');
    if (els.launch.hidden === false) renderLaunchPreview();
    renderInspector();
  }
  let lastPhone = isPhone();
  window.addEventListener('resize', throttle(() => {
    const phone = isPhone();
    if (phone !== lastPhone) { lastPhone = phone; inspectorSection = null; layoutForScreen(); }
    if (!els.shell.hidden) fitZoom();
  }));

  // ---------- Start ----------
  try {
    const saved = sessionStorage.getItem('designStudioDoc');
    if (saved && docs[saved] && !root.dataset.explicit) doc = docs[saved];
  } catch (err) { /* ignore */ }
  Array.from(els.docSelect.options).forEach((o) => { if (!docs[o.value]) o.remove(); });
  els.docSelect.value = doc.key;
  els.copyAll.hidden = !MEMBER_TAGS.includes(doc.key) || MEMBER_TAGS.filter((k) => docs[k]).length < 2;
  els.zoomRange.value = 100;
  refreshHistory();
  renderMenuState();
  layoutForScreen();
  if (doc.sizeLabel) els.sizeLabel.textContent = doc.sizeLabel;
  requestAnimationFrame(() => { fitZoom(); refresh(); });
  if (root.dataset.open === '1') enterStudio();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => renderCanvas());
  window.DesignStudio = { docs: () => docs, current: () => doc, select, switchDoc, save: () => saveDoc(doc) };
})();
