// A real request: "If someone trys to signup for a 2nd class in the hour
// they already have a class it will give them a pop up warning." A page
// opened with ?popup=1&error=... (routes/parent-portal.js's class
// register/join redirects) shows that error in the site's own popup
// (confirm-dialog.js, OK only) as well as on the page.
(function () {
  var params = new URLSearchParams(window.location.search);
  var message = params.get('error');
  if (params.get('popup') !== '1' || !message) return;
  function show() {
    if (window.confirmAction) window.confirmAction({ message: message, icon: 'icon-info-circle', safe: true, yesLabel: 'OK', infoOnly: true });
    else window.alert(message);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
  else show();
})();
