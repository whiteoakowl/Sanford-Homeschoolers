// Student Portal > Games > Tic-Tac-Toe - local pass-and-play, no server
// round-trip (see views/student-games.ejs's own header comment). Opened
// from an accepted game invite (?match=ID) it plays online instead, each
// student on their own device - see public/js/games/game-online.js. X is
// player 1 (the student who sent the invite).
(function () {
  var online = window.GameOnline && window.GameOnline.active ? window.GameOnline : null;
  var board = document.getElementById('ttt-board');
  if (!board) return;
  var cells = Array.from(board.querySelectorAll('.ttt-cell'));
  var resetBtn = document.getElementById('ttt-reset');
  var pillX = document.getElementById('ttt-pill-x');
  var pillO = document.getElementById('ttt-pill-o');
  var card = document.getElementById('ttt-card');

  var WINS = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8],
    [0, 3, 6], [1, 4, 7], [2, 5, 8],
    [0, 4, 8], [2, 4, 6],
  ];

  var state, turn, over;
  var banner = null;

  function newGame() {
    state = new Array(9).fill(null);
    turn = 'X';
    over = false;
    cells.forEach(function (cell) {
      cell.textContent = '';
      cell.removeAttribute('data-mark');
      cell.disabled = false;
    });
    if (banner) { banner.remove(); banner = null; }
    updateTurnPills();
  }

  function updateTurnPills() {
    pillX.classList.toggle('game-versus-pill-active', turn === 'X' && !over);
    pillO.classList.toggle('game-versus-pill-active', turn === 'O' && !over);
  }

  function checkWinner() {
    for (var i = 0; i < WINS.length; i++) {
      var line = WINS[i];
      if (state[line[0]] && state[line[0]] === state[line[1]] && state[line[1]] === state[line[2]]) {
        return state[line[0]];
      }
    }
    return state.every(Boolean) ? 'draw' : null;
  }

  function endGame(winner) {
    over = true;
    cells.forEach(function (cell) { cell.disabled = true; });
    updateTurnPills();
    banner = document.createElement('div');
    banner.className = 'game-win-banner';
    banner.textContent = online
      ? online.resultText(winner === 'draw' ? 0 : winner === 'X' ? 1 : 2)
      : winner === 'draw' ? "It's a Draw!" : (winner === 'X' ? 'You Win!' : 'Friend Wins!');
    card.insertBefore(banner, resetBtn);
  }

  cells.forEach(function (cell) {
    cell.addEventListener('click', function () {
      var i = parseInt(cell.dataset.i, 10);
      if (over || state[i]) return;
      if (online && !online.canMove()) return;
      state[i] = turn;
      cell.textContent = turn;
      cell.dataset.mark = turn;
      var winner = checkWinner();
      if (winner) {
        endGame(winner);
        if (online) online.moved(winner === 'draw' ? 0 : winner === 'X' ? 1 : 2);
        return;
      }
      turn = turn === 'X' ? 'O' : 'X';
      updateTurnPills();
      if (online) online.moved(null);
    });
  });

  // Online: draw whatever board the server has. winner is null while the
  // game goes on.
  function setState(saved, winner) {
    newGame();
    if (!saved || !Array.isArray(saved.cells) || saved.cells.length !== 9) return;
    state = saved.cells.map(function (m) { return m === 'X' || m === 'O' ? m : null; });
    turn = saved.turn === 'O' ? 'O' : 'X';
    cells.forEach(function (cell, i) {
      cell.textContent = state[i] || '';
      if (state[i]) cell.dataset.mark = state[i];
    });
    updateTurnPills();
    if (winner != null) endGame(winner === 0 ? 'draw' : winner === 1 ? 'X' : 'O');
  }

  function setLabel(pill, text) {
    var last = pill.lastChild;
    if (last && last.nodeType === 3) last.textContent = ' ' + text;
  }

  resetBtn.addEventListener('click', newGame);
  newGame();
  if (online) {
    online.register({
      onlineMode: function () { resetBtn.hidden = true; },
      getState: function () { return { cells: state.slice(), turn: turn }; },
      setState: setState,
      labelPlayers: function (one, two) { setLabel(pillX, one); setLabel(pillO, two); },
    });
  }
})();
