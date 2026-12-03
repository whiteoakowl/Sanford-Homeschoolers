// Online two-player mode for Tic Tac Toe, Connect Four, Checkers and
// Chess. Loaded (before the game's own script) only when the page was
// opened with ?match=ID from an accepted invite
// (views/student-game-play.ejs). Each student plays on their own
// device: the game script registers an adapter, calls
// GameOnline.canMove() before acting on a click, and GameOnline.moved()
// after each move; this file sends the board to the server, checks for
// the other player's move every second and a half, and runs the bar
// above the board (whose turn, Play again, Leave game).
//
// Player 1 is the student who sent the invite and always plays the side
// that moves first (X, yellow, the first checkers color, white).
(function () {
  'use strict';
  var bar = document.getElementById('game-online-bar');
  if (!bar) return;
  var matchId = bar.getAttribute('data-match');
  var BASE = '/student/games/online/match/' + encodeURIComponent(matchId);
  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrf = csrfMeta ? csrfMeta.content : '';
  var playersEl = bar.querySelector('.game-online-players');
  var statusEl = bar.querySelector('.game-online-status');
  var rematchBtn = bar.querySelector('.game-online-rematch');
  var leaveBtn = bar.querySelector('.game-online-leave');

  var adapter = null;
  var match = null; // last view from the server
  var sending = false;
  var timer = null;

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

  function other(p) { return p === 1 ? 2 : 1; }

  function resultText(winner) {
    if (!match) return '';
    if (winner === 0) return "It's a Draw!";
    return winner === match.you ? 'You Win!' : match.names[winner] + ' Wins!';
  }

  function render() {
    if (!match) return;
    playersEl.textContent = 'You vs ' + match.names[other(match.you)];
    rematchBtn.hidden = match.status !== 'finished';
    bar.classList.toggle('game-online-bar-yourturn', match.status === 'active' && match.turn === match.you);
    if (match.status === 'abandoned') {
      statusEl.textContent = match.leftBy === match.you ? 'You left this game.' : match.names[other(match.you)] + ' left the game.';
      rematchBtn.hidden = true;
    } else if (match.status === 'finished') {
      statusEl.textContent = resultText(match.winner);
    } else if (match.turn === match.you) {
      statusEl.textContent = 'Your turn!';
    } else {
      statusEl.textContent = 'Waiting for ' + match.names[match.turn] + '…';
    }
    if (adapter && adapter.labelPlayers) adapter.labelPlayers(match.you === 1 ? 'You' : match.names[1], match.you === 2 ? 'You' : match.names[2]);
  }

  function apply(view, force) {
    // A check that left before our own move landed can come back with
    // the older board - ignore it.
    if (!force && match && view.version < match.version) return;
    var changed = force || !match || view.version !== match.version || view.status !== match.status;
    match = view;
    if (changed && adapter) adapter.setState(view.state, view.status === 'finished' ? view.winner : null);
    render();
  }

  function refresh(force) {
    if (sending) return Promise.resolve();
    return fetch(BASE, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok && !sending) apply(d.match, force);
        else if (d && !d.ok) {
          statusEl.textContent = d.error || 'This game couldn’t be loaded.';
          clearInterval(timer);
        }
      })
      .catch(function () {});
  }

  window.GameOnline = {
    active: true,
    // The game script calls this once its board is set up.
    register: function (a) {
      adapter = a;
      if (adapter.onlineMode) adapter.onlineMode();
      refresh(true);
      timer = setInterval(function () { if (!document.hidden) refresh(false); }, 1500);
    },
    me: function () { return match ? match.you : 0; },
    canMove: function () {
      return !!match && !sending && match.status === 'active' && match.turn === match.you;
    },
    resultText: resultText,
    // After a local move. winner: 1 or 2 (player number), 0 for a draw,
    // or null when the game goes on.
    moved: function (winner) {
      if (!match) return;
      sending = true;
      var state = adapter.getState();
      // Show the move as made right away; the server confirms it.
      match.turn = other(match.you);
      if (winner === 0 || winner === 1 || winner === 2) {
        match.status = 'finished';
        match.winner = winner;
      }
      render();
      post(BASE + '/move', { version: match.version, state: state, winner: winner == null ? null : winner }).then(function (r) {
        sending = false;
        if (r.ok) {
          match.version = r.version;
          render();
        } else {
          statusEl.textContent = r.error || 'That move didn’t go through.';
          refresh(true);
        }
      }, function () {
        sending = false;
        refresh(true);
      });
    },
  };

  rematchBtn.addEventListener('click', function () {
    rematchBtn.disabled = true;
    post(BASE + '/rematch').then(function () {
      rematchBtn.disabled = false;
      refresh(true);
    });
  });

  leaveBtn.addEventListener('click', function () {
    post(BASE + '/leave').then(function () {
      window.location.href = '/student/games';
    });
  });

  window.addEventListener('visibilitychange', function () {
    if (!document.hidden) refresh(false);
  });
})();
