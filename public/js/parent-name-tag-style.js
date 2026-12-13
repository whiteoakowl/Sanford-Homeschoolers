// Parent Portal > Name Tags: the "Name tag style" dropdown shows a live
// preview of the chosen style (views/parent-name-tags.ejs).
(function () {
  const select = document.getElementById('name-tag-style');
  if (!select) return;
  const frames = document.querySelectorAll('.name-tag-style-frame');
  const note = document.getElementById('name-tag-style-note');
  function show() {
    frames.forEach((f) => { f.hidden = f.dataset.style !== select.value; });
    if (note) note.hidden = select.value === 'coop';
    const visible = document.querySelector('.name-tag-style-frame:not([hidden])');
    if (visible && window.runBadgeAutoFit) window.runBadgeAutoFit(visible);
  }
  select.addEventListener('change', show);
  show();
})();
