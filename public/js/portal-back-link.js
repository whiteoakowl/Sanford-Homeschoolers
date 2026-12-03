// A real request: "All parent portal subpages should have back buttons."
// Adds a "Back" link at the top of the page's main content on every
// Parent Portal / Family School page except the portal's own home page,
// unless the page already has its own back link (a link whose text starts
// with an arrow, e.g. "← Class Registration"). It goes back to wherever
// the parent came from inside the site; opened straight from a bookmark
// or another site, it goes to the portal's home page instead.
(function () {
  var script = document.currentScript;
  var home = (script && script.getAttribute('data-home')) || '/parent';
  var main = document.getElementById('main-content');
  if (!main) return;
  var path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/parent' || path === home) return;

  var hasOwnBack = Array.prototype.some.call(main.querySelectorAll('a'), function (a) {
    return /^\s*(←|&larr;)/.test(a.textContent) || a.hasAttribute('data-leave-warning');
  });
  if (hasOwnBack) return;

  var p = document.createElement('p');
  p.className = 'subtitle no-print portal-back-link';
  var a = document.createElement('a');
  a.href = home;
  a.textContent = '← Back';
  a.addEventListener('click', function (e) {
    var fromHere;
    try { fromHere = !!document.referrer && new URL(document.referrer).origin === window.location.origin; } catch (err) { fromHere = false; }
    if (fromHere && window.history.length > 1) {
      e.preventDefault();
      window.history.back();
    }
  });
  p.appendChild(a);
  main.insertBefore(p, main.firstChild);
})();
