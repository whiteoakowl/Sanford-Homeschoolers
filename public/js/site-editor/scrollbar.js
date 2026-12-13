// Phones: an always-visible scroll bar down the right edge of the page
// canvas. Phone browsers hide their own scroll bar, so scrolling meant
// swiping across the page and often tapping a section or element by
// accident. A real request: "Website editor mobile make sure there is a
// scroll bar on the right so that its easier to scroll the page without
// accidentally clicking on features". The bar sits in its own gutter
// beside the canvas, so dragging it never touches the page.
import { h } from './util.js';
import { on } from './state.js';

const MIN_THUMB = 44;

export function mountScrollbar(workspace, host) {
  const thumb = h('div.wxe-vscroll-thumb');
  const track = h('div.wxe-vscroll', { 'aria-hidden': 'true' }, h('div.wxe-vscroll-line'), thumb);
  host.appendChild(track);

  let frame = 0;
  const paint = () => {
    frame = 0;
    const view = workspace.clientHeight;
    const full = workspace.scrollHeight;
    const room = track.clientHeight;
    const scrollable = full - view > 2;
    track.classList.toggle('is-idle', !scrollable);
    if (!scrollable || !room) return;
    const size = Math.max(MIN_THUMB, Math.round((room * view) / full));
    const top = Math.round(((room - size) * workspace.scrollTop) / (full - view));
    thumb.style.height = size + 'px';
    thumb.style.transform = 'translateY(' + top + 'px)';
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };

  // Drag the thumb, or tap the track to jump there and keep dragging.
  let drag = null;
  track.addEventListener('pointerdown', (e) => {
    if (track.classList.contains('is-idle')) return;
    e.preventDefault();
    e.stopPropagation();
    const room = track.clientHeight;
    const size = thumb.offsetHeight;
    const r = track.getBoundingClientRect();
    const tr = thumb.getBoundingClientRect();
    // Grab the thumb where it was touched; a tap on the track centers it.
    const grab = e.clientY >= tr.top && e.clientY <= tr.bottom ? e.clientY - tr.top : size / 2;
    drag = { id: e.pointerId, top: r.top, grab, room, size };
    track.setPointerCapture(e.pointerId);
    track.classList.add('is-dragging');
    moveTo(e.clientY);
  });
  const moveTo = (y) => {
    const { top, grab, room, size } = drag;
    const span = room - size;
    if (span <= 0) return;
    const pos = Math.min(span, Math.max(0, y - top - grab));
    workspace.scrollTop = (pos / span) * (workspace.scrollHeight - workspace.clientHeight);
  };
  track.addEventListener('pointermove', (e) => {
    if (drag && e.pointerId === drag.id) {
      e.preventDefault();
      moveTo(e.clientY);
    }
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    track.classList.remove('is-dragging');
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  // A tap on the gutter must never reach the canvas underneath.
  track.addEventListener('click', (e) => e.stopPropagation());

  workspace.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(schedule);
    ro.observe(workspace);
    ro.observe(track);
  }
  on(schedule);
  // Images and fonts can grow the page after a render.
  setInterval(schedule, 800);
  schedule();
}
