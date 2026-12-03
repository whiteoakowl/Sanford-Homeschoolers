// Student Portal > Games > Chess - 8x8 board, local pass-and-play (see
// views/student-games.ejs's own header comment). Standard per-piece
// movement + capture rules (blocked by pieces in the way, pawns
// promote to queen on reaching the far rank) - deliberately does NOT
// enforce check/checkmate/castling/en passant (out of scope for a
// student-portal pass-and-play game); a captured king ends the game
// immediately instead, which keeps the rules simple enough for two
// students sharing a device without needing a real chess engine.
// Opened from an accepted game invite (?match=ID) it plays online
// instead - see public/js/games/game-online.js. Player 1 (the inviter)
// is White; Black sees the board turned around.
(function () {
  var online = window.GameOnline && window.GameOnline.active ? window.GameOnline : null;
  var names = { w: 'You', b: 'Opponent' };
  var boardEl = document.getElementById('chess-board');
  if (!boardEl) return;
  var resetBtn = document.getElementById('chess-reset');
  var turnIndicator = document.getElementById('chess-turn-indicator');
  var card = document.getElementById('chess-card');

  var SIZE = 8;
  var GLYPHS = {
    w: { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙' },
    b: { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟' },
  };
  var BACK_ROW = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];

  var grid, turn, selected, over;
  var banner = null;
  var squareEls = [];

  function buildBoard() {
    boardEl.innerHTML = '';
    squareEls = [];
    for (var r = 0; r < SIZE; r++) {
      var rowEls = [];
      for (var c = 0; c < SIZE; c++) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chess-square ' + ((r + c) % 2 === 0 ? 'chess-square-light' : 'chess-square-dark');
        btn.dataset.r = r;
        btn.dataset.c = c;
        btn.addEventListener('click', function () { onSquareClick(parseInt(this.dataset.r, 10), parseInt(this.dataset.c, 10)); });
        boardEl.appendChild(btn);
        rowEls.push(btn);
      }
      squareEls.push(rowEls);
    }
  }

  function newGame() {
    grid = Array.from({ length: SIZE }, function () { return new Array(SIZE).fill(null); });
    for (var c = 0; c < SIZE; c++) {
      grid[0][c] = { type: BACK_ROW[c], color: 'b' };
      grid[1][c] = { type: 'P', color: 'b' };
      grid[6][c] = { type: 'P', color: 'w' };
      grid[7][c] = { type: BACK_ROW[c], color: 'w' };
    }
    turn = 'w';
    selected = null;
    over = false;
    if (!squareEls.length) buildBoard();
    if (banner) { banner.remove(); banner = null; }
    render();
  }

  function inBounds(r, c) { return r >= 0 && r < SIZE && c >= 0 && c < SIZE; }

  function slideMoves(r, c, dirs, piece) {
    var moves = [];
    dirs.forEach(function (d) {
      var nr = r + d[0], nc = c + d[1];
      while (inBounds(nr, nc)) {
        if (!grid[nr][nc]) {
          moves.push([nr, nc]);
        } else {
          if (grid[nr][nc].color !== piece.color) moves.push([nr, nc]);
          break;
        }
        nr += d[0];
        nc += d[1];
      }
    });
    return moves;
  }

  function pieceMoves(r, c) {
    var piece = grid[r][c];
    if (!piece) return [];
    var moves = [];
    if (piece.type === 'P') {
      var dir = piece.color === 'w' ? -1 : 1;
      var startRow = piece.color === 'w' ? 6 : 1;
      if (inBounds(r + dir, c) && !grid[r + dir][c]) {
        moves.push([r + dir, c]);
        if (r === startRow && !grid[r + dir * 2][c]) moves.push([r + dir * 2, c]);
      }
      [-1, 1].forEach(function (dc) {
        var nr = r + dir, nc = c + dc;
        if (inBounds(nr, nc) && grid[nr][nc] && grid[nr][nc].color !== piece.color) moves.push([nr, nc]);
      });
    } else if (piece.type === 'N') {
      [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]].forEach(function (d) {
        var nr = r + d[0], nc = c + d[1];
        if (inBounds(nr, nc) && (!grid[nr][nc] || grid[nr][nc].color !== piece.color)) moves.push([nr, nc]);
      });
    } else if (piece.type === 'B') {
      moves = slideMoves(r, c, [[-1, -1], [-1, 1], [1, -1], [1, 1]], piece);
    } else if (piece.type === 'R') {
      moves = slideMoves(r, c, [[-1, 0], [1, 0], [0, -1], [0, 1]], piece);
    } else if (piece.type === 'Q') {
      moves = slideMoves(r, c, [[-1, -1], [-1, 1], [1, -1], [1, 1], [-1, 0], [1, 0], [0, -1], [0, 1]], piece);
    } else if (piece.type === 'K') {
      [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]].forEach(function (d) {
        var nr = r + d[0], nc = c + d[1];
        if (inBounds(nr, nc) && (!grid[nr][nc] || grid[nr][nc].color !== piece.color)) moves.push([nr, nc]);
      });
    }
    return moves;
  }

  function render() {
    var legal = selected ? pieceMoves(selected[0], selected[1]) : [];
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var sq = squareEls[r][c];
        var piece = grid[r][c];
        sq.textContent = piece ? GLYPHS[piece.color][piece.type] : '';
        sq.className = 'chess-square ' + ((r + c) % 2 === 0 ? 'chess-square-light' : 'chess-square-dark') +
          (piece ? (piece.color === 'w' ? ' chess-piece-white' : ' chess-piece-black') : '') +
          (selected && selected[0] === r && selected[1] === c ? ' chess-square-selected' : '') +
          (legal.some(function (m) { return m[0] === r && m[1] === c; }) ? ' chess-square-selectable' : '');
      }
    }
    var toMove = online ? (online.me() === (turn === 'w' ? 1 : 2) ? 'You' : names[turn]) : names[turn];
    turnIndicator.textContent = over ? turnIndicator.textContent : (turn === 'w' ? 'White' : 'Black') + ' to move (' + toMove + ')';
  }

  function onSquareClick(r, c) {
    if (over) return;
    if (online && !online.canMove()) return;
    var piece = grid[r][c];

    if (selected) {
      var legal = pieceMoves(selected[0], selected[1]);
      var target = legal.find(function (m) { return m[0] === r && m[1] === c; });
      if (target) {
        var captured = grid[r][c];
        grid[r][c] = grid[selected[0]][selected[1]];
        grid[selected[0]][selected[1]] = null;
        if (grid[r][c].type === 'P' && (r === 0 || r === SIZE - 1)) grid[r][c] = { type: 'Q', color: grid[r][c].color };
        selected = null;
        if (captured && captured.type === 'K') {
          endGame(turn);
          if (online) online.moved(turn === 'w' ? 1 : 2);
          return;
        }
        turn = turn === 'w' ? 'b' : 'w';
        render();
        if (online) online.moved(null);
        return;
      }
      if (piece && piece.color === turn) { selected = [r, c]; return render(); }
      selected = null;
      return render();
    }

    if (piece && piece.color === turn) { selected = [r, c]; render(); }
  }

  function endGame(winnerColor) {
    over = true;
    render();
    var text = online ? online.resultText(winnerColor === 'w' ? 1 : 2) : winnerColor === 'w' ? 'You Win!' : 'Opponent Wins!';
    turnIndicator.textContent = text;
    banner = document.createElement('div');
    banner.className = 'game-win-banner';
    banner.textContent = text;
    card.insertBefore(banner, resetBtn);
  }


  // Puts a name in place of the first bit of plain text in el ("You",
  // "Opponent").
  function setLabel(el, text) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.textContent.trim()) { n.textContent = ' ' + text + ' '; return; }
    }
  }

  var TYPES = { K: 1, Q: 1, R: 1, B: 1, N: 1, P: 1 };
  // Online: draw whatever board the server has (winner null = game on).
  function setState(saved, winner) {
    newGame();
    if (saved && Array.isArray(saved.grid) && saved.grid.length === SIZE) {
      for (var r = 0; r < SIZE; r++) {
        for (var c = 0; c < SIZE; c++) {
          var p = saved.grid[r] && saved.grid[r][c];
          grid[r][c] = p && TYPES[p.type] && (p.color === 'w' || p.color === 'b') ? { type: p.type, color: p.color } : null;
        }
      }
      turn = saved.turn === 'b' ? 'b' : 'w';
    }
    render();
    if (winner === 1 || winner === 2) endGame(winner === 1 ? 'w' : 'b');
  }

  resetBtn.addEventListener('click', newGame);
  newGame();
  if (online) {
    var scoreRows = card.querySelectorAll('.chess-score-row');
    online.register({
      onlineMode: function () { resetBtn.hidden = true; },
      getState: function () { return { grid: grid.map(function (row) { return row.map(function (p) { return p ? { type: p.type, color: p.color } : null; }); }), turn: turn }; },
      setState: setState,
      labelPlayers: function (one, two) {
        boardEl.classList.toggle('game-board-flipped', online.me() === 2);
        if (names.w === one && names.b === two) return;
        names = { w: one, b: two };
        setLabel(scoreRows[0], one);
        setLabel(scoreRows[1], two);
        if (!over) render();
      },
    });
  }
})();
