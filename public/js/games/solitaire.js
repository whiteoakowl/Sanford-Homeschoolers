// Student Portal > Games > Solitaire (Klondike).
//
// A real request: "The solitaire game on student portal does not allow
// you to drag and drop the cards to play the game." Cards now drag and
// drop with a mouse, finger or pen (Pointer Events, so one code path for
// all three). Tap/click-to-select still works too: tap a card, then tap
// where it should go. Double-click/double-tap sends a card to its
// foundation when it fits. Any face-up card in a tableau column can be
// picked up, carrying every card on top of it, as in real Klondike.
(function () {
  var tableauEl = document.getElementById('sol-tableau');
  if (!tableauEl) return;
  var stockEl = document.getElementById('sol-stock');
  var wasteEl = document.getElementById('sol-waste');
  var foundationEl = document.getElementById('sol-foundation');
  var resetBtn = document.getElementById('sol-reset');
  var card = document.getElementById('sol-card');

  var SUITS = ['♠', '♥', '♦', '♣'];
  var RED = { '♥': true, '♦': true };
  var RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  var TABLEAU_STEP = 16; // px between stacked cards in a column
  var DRAG_THRESHOLD = 6; // px a pointer must move before a press becomes a drag

  var stock, waste, tableau, foundations, selected, banner;

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function newDeck() {
    var deck = [];
    SUITS.forEach(function (s) {
      RANKS.forEach(function (r, i) { deck.push({ suit: s, rank: r, val: i + 1, red: !!RED[s], up: false }); });
    });
    return shuffle(deck);
  }

  function newGame() {
    var deck = newDeck();
    tableau = [];
    for (var i = 0; i < 7; i++) {
      var pile = deck.splice(0, i + 1);
      pile[pile.length - 1].up = true;
      tableau.push(pile);
    }
    stock = deck;
    waste = [];
    foundations = { '♠': [], '♥': [], '♦': [], '♣': [] };
    selected = null;
    if (banner) { banner.remove(); banner = null; }
    render();
  }

  function cardLabel(c) { return c.rank + c.suit; }

  function makeCardEl(c, faceUp, extraClass) {
    var el = document.createElement('div');
    el.className = 'sol-card' + (faceUp ? (c.red ? ' sol-card-red' : ' sol-card-black') : ' sol-card-back') + (extraClass ? ' ' + extraClass : '');
    if (faceUp) {
      el.textContent = cardLabel(c);
      el.setAttribute('aria-label', c.rank + ' of ' + ({ '♠': 'spades', '♥': 'hearts', '♦': 'diamonds', '♣': 'clubs' })[c.suit]);
    }
    return el;
  }

  // ---- Where a picked-up card comes from -------------------------------
  // source: { type: 'waste' } | { type: 'tableau', col, row } | { type: 'foundation', suit }
  function cardsFor(source) {
    if (source.type === 'waste') return waste.length ? [waste[waste.length - 1]] : [];
    if (source.type === 'foundation') {
      var f = foundations[source.suit];
      return f.length ? [f[f.length - 1]] : [];
    }
    return tableau[source.col].slice(source.row);
  }

  function sameSource(a, b) {
    return !!a && !!b && a.type === b.type && a.col === b.col && a.row === b.row && a.suit === b.suit;
  }

  function isSelected(source) {
    return selected && sameSource(selected, source);
  }

  function render() {
    stockEl.innerHTML = '';
    stockEl.appendChild(makeCardEl(null, false, stock.length ? '' : 'sol-pile-empty'));
    stockEl.classList.toggle('sol-empty', stock.length === 0);

    wasteEl.innerHTML = '';
    if (waste.length) {
      var top = waste[waste.length - 1];
      var wEl = makeCardEl(top, true, 'sol-draggable' + (isSelected({ type: 'waste' }) ? ' sol-card-selected' : ''));
      wireCard(wEl, { type: 'waste' });
      wasteEl.appendChild(wEl);
    }

    foundationEl.innerHTML = '';
    SUITS.forEach(function (s) {
      var pile = foundations[s];
      var slot = document.createElement('div');
      slot.className = 'sol-pile sol-drop';
      slot.dataset.dropType = 'foundation';
      slot.dataset.suit = s;
      if (pile.length) {
        var fEl = makeCardEl(pile[pile.length - 1], true, 'sol-draggable' + (isSelected({ type: 'foundation', suit: s }) ? ' sol-card-selected' : ''));
        wireCard(fEl, { type: 'foundation', suit: s });
        slot.appendChild(fEl);
      } else {
        var empty = document.createElement('div');
        empty.className = 'sol-card sol-pile-empty';
        empty.textContent = s;
        slot.appendChild(empty);
      }
      slot.addEventListener('click', function () { tryMoveTo({ type: 'foundation', suit: s }); });
      foundationEl.appendChild(slot);
    });

    tableauEl.innerHTML = '';
    tableau.forEach(function (pile, ci) {
      var col = document.createElement('div');
      col.className = 'sol-col sol-drop';
      col.dataset.dropType = 'tableau';
      col.dataset.col = ci;
      if (!pile.length) {
        var empty = document.createElement('div');
        empty.className = 'sol-card sol-pile-empty';
        col.appendChild(empty);
      }
      var selectedRow = selected && selected.type === 'tableau' && selected.col === ci ? selected.row : -1;
      pile.forEach(function (c, ri) {
        var inSelection = selectedRow !== -1 && ri >= selectedRow;
        var el = makeCardEl(c, c.up, (c.up ? 'sol-draggable' : '') + (inSelection ? ' sol-card-selected' : ''));
        el.style.top = (ri * TABLEAU_STEP) + 'px';
        if (c.up) wireCard(el, { type: 'tableau', col: ci, row: ri });
        col.appendChild(el);
      });
      // Tall enough to hold its cards, so the whole column is a drop target.
      col.style.minHeight = Math.max(9 * 16, (pile.length - 1) * TABLEAU_STEP + 70) + 'px';
      col.addEventListener('click', function () { tryMoveTo({ type: 'tableau', col: ci }); });
      tableauEl.appendChild(col);
    });
  }

  // ---- Tap / click to select, then tap the destination ------------------
  function tapCard(source) {
    if (isSelected(source)) { selected = null; render(); return; }
    // Tapping a card while another is selected first tries to move the
    // selection onto it (so you can tap the destination card itself).
    if (selected) {
      var dest = source.type === 'tableau' ? { type: 'tableau', col: source.col }
        : source.type === 'foundation' ? { type: 'foundation', suit: source.suit } : null;
      if (dest && moveCards(selected, dest)) return;
    }
    selected = source;
    render();
  }

  function tryMoveTo(dest) {
    if (!selected) return;
    if (!moveCards(selected, dest)) {
      if (dest.type === 'tableau' && selected.type === 'tableau' && selected.col === dest.col) { selected = null; render(); }
    }
  }

  // ---- Rules -------------------------------------------------------------
  function canStackTableau(target, moving) {
    if (!target) return moving.rank === 'K';
    return target.up && target.red !== moving.red && target.val === moving.val + 1;
  }

  function canStackFoundation(suit, moving) {
    if (moving.suit !== suit) return false;
    var pile = foundations[suit];
    var topVal = pile.length ? pile[pile.length - 1].val : 0;
    return moving.val === topVal + 1;
  }

  // Moves the card(s) from `source` to `dest` if the rules allow it.
  // Returns true when something moved.
  function moveCards(source, dest) {
    var moving = cardsFor(source);
    if (!moving.length) return false;
    var first = moving[0];

    if (dest.type === 'foundation') {
      if (moving.length !== 1 || !canStackFoundation(dest.suit, first)) return false;
      if (source.type === 'foundation' && source.suit === dest.suit) return false;
    } else if (dest.type === 'tableau') {
      if (source.type === 'tableau' && source.col === dest.col) return false;
      var pile = tableau[dest.col];
      if (!canStackTableau(pile.length ? pile[pile.length - 1] : null, first)) return false;
    } else {
      return false;
    }

    removeFromSource(source, moving.length);
    if (dest.type === 'foundation') foundations[dest.suit].push(first);
    else Array.prototype.push.apply(tableau[dest.col], moving);
    selected = null;
    checkWin();
    render();
    return true;
  }

  function removeFromSource(source, count) {
    if (source.type === 'waste') {
      waste.pop();
    } else if (source.type === 'foundation') {
      foundations[source.suit].pop();
    } else {
      var pile = tableau[source.col];
      pile.splice(pile.length - count, count);
      if (pile.length) pile[pile.length - 1].up = true;
    }
  }

  // Double-click / double-tap: send a single card to its foundation.
  function autoToFoundation(source) {
    var moving = cardsFor(source);
    if (moving.length !== 1 || source.type === 'foundation') return false;
    return moveCards(source, { type: 'foundation', suit: moving[0].suit });
  }

  // ---- Drag and drop (mouse, touch and pen) ------------------------------
  var drag = null;
  var lastTap = { time: 0, key: '' };

  function wireCard(el, source) {
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      drag = { source: source, el: el, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId, ghost: null, moved: false };
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    });
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', cancelDrag);
    // Clicks are handled in pointerup (tap) so the column's own click
    // handler doesn't also fire for the same press.
    el.addEventListener('click', function (e) { e.stopPropagation(); });
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    var dx = e.clientX - drag.startX;
    var dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      startGhost();
    }
    e.preventDefault();
    drag.ghost.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
    highlightTarget(dropTargetAt(e.clientX, e.clientY));
  }

  function startGhost() {
    drag.moved = true;
    var moving = cardsFor(drag.source);
    var rect = drag.el.getBoundingClientRect();
    var ghost = document.createElement('div');
    ghost.className = 'sol-drag-ghost';
    ghost.style.left = rect.left + 'px';
    ghost.style.top = rect.top + 'px';
    ghost.style.width = rect.width + 'px';
    moving.forEach(function (c, i) {
      var g = makeCardEl(c, true, '');
      g.style.top = (i * TABLEAU_STEP) + 'px';
      ghost.appendChild(g);
    });
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    // Hide the originals while they're "in the hand".
    hideOriginals(true);
    selected = null;
  }

  function hideOriginals(hidden) {
    var src = drag.source;
    if (src.type === 'tableau') {
      var colEl = tableauEl.querySelector('.sol-col[data-col="' + src.col + '"]');
      var cards = colEl ? colEl.querySelectorAll('.sol-card') : [];
      for (var i = src.row; i < cards.length; i++) cards[i].style.visibility = hidden ? 'hidden' : '';
    } else {
      drag.el.style.visibility = hidden ? 'hidden' : '';
    }
  }

  function dropTargetAt(x, y) {
    if (drag && drag.ghost) drag.ghost.style.display = 'none';
    var hit = document.elementFromPoint(x, y);
    if (drag && drag.ghost) drag.ghost.style.display = '';
    var target = hit && hit.closest ? hit.closest('.sol-drop') : null;
    if (!target || !card.contains(target)) return null;
    return target.dataset.dropType === 'foundation'
      ? { type: 'foundation', suit: target.dataset.suit, el: target }
      : { type: 'tableau', col: parseInt(target.dataset.col, 10), el: target };
  }

  var highlighted = null;
  function highlightTarget(target) {
    var el = target ? target.el : null;
    if (highlighted === el) return;
    if (highlighted) highlighted.classList.remove('sol-drop-hover');
    if (el) el.classList.add('sol-drop-hover');
    highlighted = el;
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    var d = drag;
    if (!d.moved) {
      drag = null;
      // A tap. Two quick taps on the same card send it to its foundation.
      var key = JSON.stringify(d.source);
      var now = Date.now();
      if (lastTap.key === key && now - lastTap.time < 350 && autoToFoundation(d.source)) {
        lastTap = { time: 0, key: '' };
        return;
      }
      lastTap = { time: now, key: key };
      tapCard(d.source);
      return;
    }
    var target = dropTargetAt(e.clientX, e.clientY);
    finishDrag();
    if (!target || !moveCards(d.source, { type: target.type, col: target.col, suit: target.suit })) render();
  }

  function finishDrag() {
    if (drag && drag.ghost) drag.ghost.remove();
    if (drag && drag.moved) hideOriginals(false);
    highlightTarget(null);
    drag = null;
  }

  function cancelDrag() {
    if (!drag) return;
    finishDrag();
    render();
  }

  // ---- Stock and waste ---------------------------------------------------
  stockEl.addEventListener('click', function () {
    if (!stock.length) {
      stock = waste.reverse(); stock.forEach(function (c) { c.up = false; });
      waste = [];
    } else {
      var c = stock.pop();
      c.up = true;
      waste.push(c);
    }
    selected = null;
    render();
  });

  function checkWin() {
    var total = SUITS.reduce(function (n, s) { return n + foundations[s].length; }, 0);
    if (total === 52 && !banner) {
      banner = document.createElement('div');
      banner.className = 'game-win-banner';
      banner.textContent = 'You won! 🎉';
      card.insertBefore(banner, resetBtn);
    }
  }

  resetBtn.addEventListener('click', newGame);
  newGame();

  // Test hook: lets the browser test set up a known position.
  window.__solitaireTest = {
    state: function () { return { stock: stock, waste: waste, tableau: tableau, foundations: foundations }; },
    set: function (s) { stock = s.stock; waste = s.waste; tableau = s.tableau; foundations = s.foundations; selected = null; render(); },
  };
})();
