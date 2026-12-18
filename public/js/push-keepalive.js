// A real report: "Turning on push notifications in parent portal. Came
// back later and it had turned off." Browsers can quietly drop or replace
// a device's push subscription (iPhone/iPad Home Screen apps especially,
// and Chrome when it rotates one) - nothing ever put it back, so the
// Notifications page then read "Off on this device." Once a member turns
// push on here (public/js/push-notifications.js sets 'shPushWanted'),
// every portal page quietly makes sure this device is still subscribed
// and that the server has its current subscription. Turning it off clears
// the flag, so this never turns push back on against their wishes.
(function () {
  var script = document.currentScript;
  var publicKey = script && script.getAttribute('data-public-key');
  if (!publicKey) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  var wanted;
  try {
    wanted = window.localStorage.getItem('shPushWanted') === '1';
  } catch (e) {
    return;
  }
  if (!wanted || Notification.permission !== 'granted') return;
  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrf = csrfMeta ? csrfMeta.getAttribute('content') : '';
  function key(base64) {
    var padding = '='.repeat((4 - (base64.length % 4)) % 4);
    var raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  // Once per browser session is plenty.
  try {
    if (window.sessionStorage.getItem('shPushSynced') === '1') return;
  } catch (e) { /* keep going */ }
  navigator.serviceWorker
    .register('/sw.js')
    .then(function () { return navigator.serviceWorker.ready; })
    .then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(publicKey) });
      });
    })
    .then(function (sub) {
      return fetch('/notifications/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
    })
    .then(function (r) {
      if (r && r.ok) {
        try { window.sessionStorage.setItem('shPushSynced', '1'); } catch (e) { /* ignore */ }
      }
    })
    .catch(function () {});
})();
