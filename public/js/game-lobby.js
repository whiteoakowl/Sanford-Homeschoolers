// Student Portal game lobby (loaded on every Student Portal page from
// views/partials/portal-nav.ejs). Checks in with the server so other
// students can see this student is online, pops up "X would like to
// play <Game> with you" invites, and tells the sender when an invite is
// accepted (and takes them to the game), declined or unanswered. On the
// Games pages it also fills in the "Students online" panel
// (views/partials/games/online-panel.ejs). Plain polling: the site runs
// as serverless functions, so there's no live connection to push over.
(function () {
  'use strict';
  var BASE = '/student/games/online';
  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrf = csrfMeta ? csrfMeta.content : '';
  var panel = document.getElementById('game-lobby-panel');
  var POLL_MS = panel ? 6000 : 15000;
  var shownInvites = {};
  var pollTimer = null;
  var playersTimer = null;

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false }; });
    });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---- Toasts --------------------------------------------------------
  var toastWrap = null;
  function toast(message, kind) {
    if (!toastWrap) {
      toastWrap = el('div', 'game-toasts');
      toastWrap.setAttribute('role', 'status');
      toastWrap.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastWrap);
    }
    var t = el('div', 'game-toast' + (kind ? ' game-toast-' + kind : ''), message);
    toastWrap.appendChild(t);
    setTimeout(function () { t.classList.add('game-toast-out'); }, 4500);
    setTimeout(function () { t.remove(); }, 5000);
  }

  // ---- Incoming invite popup -----------------------------------------
  var queue = [];
  var current = null;
  function showNextInvite() {
    if (current || queue.length === 0) return;
    var inv = queue.shift();
    current = inv;
    var overlay = el('div', 'game-invite-overlay');
    var box = el('div', 'game-invite-box');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'game-invite-title');
    var icon = el('div', 'game-invite-icon', '🎮');
    var title = el('h2', 'game-invite-title', 'Game invite!');
    title.id = 'game-invite-title';
    var msg = el('p', 'game-invite-msg', inv.fromName + ' would like to play ' + inv.gameTitle + ' with you.');
    var row = el('div', 'game-invite-actions');
    var yes = el('button', 'primary-btn', 'Play');
    yes.type = 'button';
    var no = el('button', 'btn-secondary', 'No thanks');
    no.type = 'button';
    row.appendChild(no);
    row.appendChild(yes);
    box.appendChild(icon);
    box.appendChild(title);
    box.appendChild(msg);
    box.appendChild(row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    yes.focus();

    function close() {
      overlay.remove();
      current = null;
      showNextInvite();
    }
    function answer(accept) {
      yes.disabled = no.disabled = true;
      post(BASE + '/invites/' + inv.id + '/respond', { accept: accept }).then(function (r) {
        if (accept && r.ok && r.url) {
          window.location.href = r.url;
          return;
        }
        if (!r.ok && r.error) toast(r.error, 'warn');
        close();
      });
    }
    yes.addEventListener('click', function () { answer(true); });
    no.addEventListener('click', function () { answer(false); });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') answer(false);
    });
    // The invite expires on the server after two minutes; drop the popup
    // too so a student coming back to the tab later doesn't accept a stale one.
    setTimeout(function () {
      if (current === inv) {
        toast('The invite from ' + inv.fromName + ' expired.');
        close();
      }
    }, 110000);
  }

  function handlePoll(data) {
    if (!data || !data.ok) return;
    (data.incoming || []).forEach(function (inv) {
      if (shownInvites[inv.id]) return;
      shownInvites[inv.id] = true;
      queue.push(inv);
    });
    showNextInvite();
    (data.answers || []).forEach(function (a) {
      if (a.status === 'accepted') {
        toast(a.toName + ' said yes! Starting ' + a.gameTitle + '…', 'good');
        if (a.url) setTimeout(function () { window.location.href = a.url; }, 1200);
      } else if (a.status === 'declined') {
        toast(a.toName + ' said no thanks to ' + a.gameTitle + '.');
      } else {
        toast(a.toName + " didn't answer your " + a.gameTitle + ' invite.');
      }
    });
    if (panel && data.blocked) renderBlocked();
  }

  function poll() {
    if (document.hidden) return;
    post(BASE + '/poll').then(handlePoll).catch(function () {});
  }

  function startPolling() {
    clearInterval(pollTimer);
    poll();
    pollTimer = setInterval(poll, POLL_MS);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      startPolling();
      if (panel) loadPlayers();
    }
  });

  // ---- "Students online" panel (Games pages only) --------------------
  var games = [];
  var currentGame = '';
  var list, toggle, status, gamePicker;

  function renderBlocked() {
    list.innerHTML = '';
    list.appendChild(el('li', 'game-lobby-empty', 'A parent has turned off game invites for your account.'));
    if (toggle) toggle.closest('label').hidden = true;
  }

  function renderPlayers(data) {
    if (data.blocked) return renderBlocked();
    toggle.checked = !data.hidden;
    status.textContent = data.hidden ? 'Other students can’t see you or invite you.' : 'Other students can see you and invite you.';
    list.innerHTML = '';
    if (!data.players.length) {
      list.appendChild(el('li', 'game-lobby-empty', 'No other students are online right now. Check back soon!'));
      return;
    }
    data.players.forEach(function (p) {
      var li = el('li', 'game-lobby-player');
      var dot = el('span', 'game-lobby-dot');
      dot.setAttribute('aria-hidden', 'true');
      li.appendChild(dot);
      li.appendChild(el('span', 'game-lobby-name', p.name));
      var btn = el('button', 'primary-btn game-lobby-invite', 'Invite');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Invite ' + p.name + ' to play');
      btn.addEventListener('click', function () {
        var game = currentGame || (gamePicker && gamePicker.value);
        if (!game) return;
        btn.disabled = true;
        post(BASE + '/invite', { to: p.accountId, game: game }).then(function (r) {
          if (r.ok) {
            btn.textContent = 'Invited!';
            var title = (games.find(function (g) { return g.key === game; }) || {}).title || 'a game';
            toast('Invite sent to ' + p.name + ' for ' + title + '. Waiting for an answer…', 'good');
          } else {
            btn.disabled = false;
            toast(r.error || 'That invite couldn’t be sent.', 'warn');
          }
        });
      });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function loadPlayers() {
    if (document.hidden) return;
    fetch(BASE + '/players', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.ok) renderPlayers(d); })
      .catch(function () {});
  }

  function setupPanel() {
    try { games = JSON.parse(panel.getAttribute('data-games') || '[]'); } catch (e) { games = []; }
    currentGame = panel.getAttribute('data-game') || '';
    list = panel.querySelector('.game-lobby-list');
    toggle = panel.querySelector('.game-lobby-visible');
    status = panel.querySelector('.game-lobby-status');
    gamePicker = panel.querySelector('.game-lobby-game');
    toggle.addEventListener('change', function () {
      post(BASE + '/settings', { hidden: !toggle.checked }).then(function () { loadPlayers(); });
    });
    loadPlayers();
    playersTimer = setInterval(loadPlayers, 10000);
  }

  if (panel) setupPanel();
  startPolling();
  window.__gameLobby = { poll: poll, loadPlayers: loadPlayers, toast: toast };
})();
