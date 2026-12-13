// Page header banner (a real request: "Make this the page header for
// all pages/subpages on every portal", from a picture of illustrated
// banner headers: Back button on the left, a picture and the page title
// in the middle, an orange Menu button on the right, leaves and waves
// around the edges, alternating cream and navy).
//
// Every portal page already has one page title <h1> inside
// #main-content, so this wraps that heading in the banner instead of
// every view carrying its own copy. Loaded by partials/admin-nav.ejs and
// partials/portal-nav.ejs (data-home = that portal's home page, same as
// portal-back-link.js). A page opts out with data-no-page-banner on the
// heading or any wrapper around it.
//
// Menu opens the current section's subpages (the same links as the
// orange bar's subpage popup) when the page has them, otherwise the
// portal's own sidebar links.
(function () {
  var script = document.currentScript;
  var home = (script && script.getAttribute('data-home')) || '/portal';

  // Picture for the banner, picked from the page's address and title.
  // First match wins, so more specific words come first.
  var ICONS = [
    [/name ?tag/, '✏️'],
    [/check-?in|check-?out|attendance|absence|late/, '✅'],
    [/class|schedule|lesson|course|curriculum|teacher|homework|assignment|grade/, '📖'],
    [/director|member|famil|people|roster|student|parent|renewal|registration/, '🌍'],
    [/event|calendar/, '🗓️'],
    [/account|invoice|payment|fee|financ|billing|budget|expense|charge|refund/, '💰'],
    [/communication|announce|email|text|message|newsletter|notification/, '📣'],
    [/chat|forum|discussion/, '💬'],
    [/volunteer|duty|committee|sign-?up/, '🤝'],
    [/photo|yearbook|gallery|album/, '📷'],
    [/library|book|publication|resource|link/, '📚'],
    [/log|report|history|audit/, '📋'],
    [/form|survey|polic|rule|document|agreement/, '📝'],
    [/shop|store|order|product|classified/, '🛍️'],
    [/business|directory/, '🏪'],
    [/babysit/, '🍼'],
    [/training|orientation|learn/, '🎓'],
    [/fun|game|award|badge/, '🎉'],
    [/help|faq|support/, '💡'],
    [/setting|design|site|theme|page/, '🎨'],
    [/profile|account/, '🙂'],
  ];

  function iconFor(text) {
    var t = text.toLowerCase();
    for (var i = 0; i < ICONS.length; i++) if (ICONS[i][0].test(t)) return ICONS[i][1];
    return '🦉';
  }

  // The four banner looks from the picture, each given to a group of
  // related sections (matched on the page address first, then its title):
  //   1 Cream + sparkles (Events)       - events, calendar, news, chat, home
  //   2 Navy + book/pencil (Classes)    - classes, teaching, attendance, logs
  //   3 Cream explorer (Directory)      - people, money, volunteering, help
  //   4 Navy creative, script (Name Tags) - making things: tags, print, forms, shop
  var STYLES = [
    [4, /name-?tag|design|print|form|shop|store|classified|yearbook|photo-?book|site|website|publication|resource|link|badge|award|theme/],
    [2, /class|schedule|lesson|teacher|assistant|course|curriculum|homework|assignment|grade|attendance|check-?in|check-?out|roster|log|library|book|training|orientation|student|floater|setup|cleanup|absence|substitute/],
    [3, /member|famil|director|account|invoice|payment|fee|financ|billing|budget|expense|refund|volunteer|committee|duty|babysit|business|setting|help|faq|support|profile|renewal|registration|portal/],
    [1, /event|calendar|communication|announce|email|text|message|newsletter|notification|chat|forum|photo|gallery|fun|game|home|dashboard/],
  ];
  function styleFor(path, title) {
    var sources = [path.toLowerCase(), title.toLowerCase()];
    for (var s = 0; s < sources.length; s++) {
      for (var i = 0; i < STYLES.length; i++) if (STYLES[i][1].test(sources[s])) return STYLES[i][0];
    }
    return 1;
  }
  var DECO_BY_STYLE = {
    1: '<span class="ph-spark ph-spark-1">✦</span><span class="ph-spark ph-spark-2">✦</span><span class="ph-spark ph-spark-3">✧</span><span class="ph-spark ph-spark-4">✦</span>',
    2: '<span class="ph-doodle ph-doodle-pencil">✏️</span><span class="ph-doodle ph-doodle-apple">🍎</span><span class="ph-spark ph-spark-3">✦</span>',
    3: '<span class="ph-doodle ph-doodle-books">📚</span><span class="ph-spark ph-spark-1">✦</span><span class="ph-spark ph-spark-3">✧</span>',
    4: '<svg class="ph-trail" viewBox="0 0 300 60" preserveAspectRatio="none"><path d="M5 45 C 60 5, 110 60, 160 30 S 250 10, 290 20"/></svg><span class="ph-doodle ph-doodle-plane">✈</span><span class="ph-doodle ph-doodle-star">⭐</span>',
  };

  // Background art matched to the picture: paper texture, watercolor
  // leaf branches at the edges and layered waves along the bottom (each
  // look has its own waves - see .ph-style-* in styles.css for colors).
  var PAPER = '<svg class="ph-paper" aria-hidden="true"><filter id="ph-paper-noise"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 0"/></filter><rect width="100%" height="100%" filter="url(#ph-paper-noise)"/></svg>' +
    '<span class="ph-wash ph-wash-1"></span><span class="ph-wash ph-wash-2"></span>';
  var LEAF_GREEN = ['#6f8f3a', '#97b04e', '#56783a', '#b5c46a'];
  var LEAF_BLUE = ['#4a78b5', '#6f9ad0', '#35609a', '#8fb3dd'];
  // A curved stem with alternating leaves (viewBox 60x120, base at the bottom).
  function leafBranch(cls, colors) {
    var leaves = [
      [30, 100, -40, 0], [33, 84, 35, 1], [27, 70, -35, 2], [34, 56, 40, 3], [28, 42, -30, 0], [33, 30, 35, 1], [30, 17, -10, 2],
    ];
    var out = '<svg class="' + cls + '" viewBox="-6 0 72 120" aria-hidden="true"><path d="M30 120 C 26 90, 36 60, 30 10" fill="none" stroke="#5d7a34" stroke-width="2" stroke-linecap="round" opacity="0.8"/>';
    leaves.forEach(function (l) {
      out += '<ellipse cx="' + l[0] + '" cy="' + l[1] + '" rx="8.5" ry="15" transform="rotate(' + l[2] + ' ' + l[0] + ' ' + l[1] + ') translate(' + (l[2] < 0 ? -9 : 9) + ' 0)" fill="' + colors[l[3]] + '" opacity="0.88"/>';
    });
    return out + '</svg>';
  }
  function wave(paths) {
    return '<svg class="ph-wave" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">' + paths.map(function (p) {
      return '<path class="' + p[0] + '" d="' + p[1] + '"/>';
    }).join('') + '</svg>';
  }
  var WAVES = {
    // Cream: orange sand over a deep blue wave that sweeps up on the right.
    1: wave([
      ['ph-w-glow', 'M0 48 C 240 22, 520 66, 760 36 S 950 2, 1000 6 L1000 100 L0 100 Z'],
      ['ph-w-sand', 'M0 56 C 250 32, 520 74, 760 46 S 950 12, 1000 16 L1000 100 L0 100 Z'],
      ['ph-w-sea', 'M0 72 C 260 50, 520 90, 770 62 S 950 30, 1000 34 L1000 100 L0 100 Z'],
      ['ph-w-deep', 'M0 86 C 300 70, 560 98, 820 80 S 960 60, 1000 62 L1000 100 L0 100 Z'],
    ]),
    // Navy: an orange band with a lighter blue wave below.
    2: wave([
      ['ph-w-sand', 'M0 58 C 220 40, 480 80, 720 56 S 940 38, 1000 44 L1000 100 L0 100 Z'],
      ['ph-w-sea', 'M0 74 C 240 58, 500 92, 760 70 S 950 56, 1000 60 L1000 100 L0 100 Z'],
      ['ph-w-deep', 'M0 88 C 300 76, 600 100, 860 86 S 970 78, 1000 80 L1000 100 L0 100 Z'],
    ]),
    // Cream explorer: a soft light-blue wave with a thin sand edge.
    3: wave([
      ['ph-w-glow', 'M0 58 C 260 36, 540 78, 780 50 S 950 30, 1000 32 L1000 100 L0 100 Z'],
      ['ph-w-sand', 'M0 64 C 260 44, 540 84, 780 58 S 950 38, 1000 40 L1000 100 L0 100 Z'],
      ['ph-w-sea', 'M0 72 C 260 54, 540 92, 790 68 S 955 48, 1000 50 L1000 100 L0 100 Z'],
      ['ph-w-deep', 'M0 88 C 320 74, 600 100, 860 86 S 970 74, 1000 76 L1000 100 L0 100 Z'],
    ]),
    // Navy creative: an orange hill rising on the left, light blue on the right.
    4: wave([
      ['ph-w-sand', 'M0 44 C 140 40, 300 62, 480 74 S 820 86, 1000 82 L1000 100 L0 100 Z'],
      ['ph-w-sea', 'M260 100 C 420 84, 640 66, 820 62 S 960 56, 1000 56 L1000 100 Z'],
      ['ph-w-deep', 'M0 90 C 260 80, 520 98, 760 88 S 940 82, 1000 84 L1000 100 L0 100 Z'],
    ]),
  };

  var scriptFontLoaded = false;
  function loadScriptFont() {
    if (scriptFontLoaded) return;
    scriptFontLoaded = true;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Pacifico&display=swap';
    link.onload = function () { if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAll); else fitAll(); };
    document.head.appendChild(link);
  }

  function findTitle(main) {
    var all = main.querySelectorAll('h1');
    for (var i = 0; i < all.length; i++) {
      var h = all[i];
      // A print preview's screen-only title (.print-preview-header is
      // .no-print) stays where it is: moved into a banner it escaped the
      // no-print box and printed, pushing the Annual Calendar PDF onto a
      // 2nd page (a real bug report: "pdf and print bleed onto 2nd page").
      if (h.closest('[data-no-page-banner], dialog, template, .print-only, .print-header, .print-preview-header, .no-print, .ph-banner, .cf-stage, .cf-hero, .cfe-topbar, [hidden]')) continue;
      return h;
    }
    return null;
  }

  // A page's own "← All Events"-style link right above (or just under) its title becomes
  // the banner's Back target (and its now-duplicate line is hidden).
  function ownBackLink(main, h1) {
    var links = main.querySelectorAll('a');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (!/^\s*←/.test(a.textContent)) continue;
      if (a.closest('.ph-banner, .portal-back-link')) continue;
      // Links before the title, or just under it (within a few lines).
      if (a.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING) return a;
      var gap = a.getBoundingClientRect().top - h1.getBoundingClientRect().bottom;
      if (gap >= 0 && gap < 140) return a;
    }
    return null;
  }

  function goBack(e, fallback) {
    var fromHere;
    try { fromHere = !!document.referrer && new URL(document.referrer).origin === window.location.origin; } catch (err) { fromHere = false; }
    if (!fallback && fromHere && window.history.length > 1) {
      e.preventDefault();
      window.history.back();
    }
  }

  function svgIcon(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"/></svg>';
  }

  function menuLinks() {
    var dialog = window.PageTabs && window.PageTabs.findCurrentSectionDialog ? window.PageTabs.findCurrentSectionDialog() : null;
    var links = [];
    if (dialog) {
      dialog.querySelectorAll('a.view-tab').forEach(function (a) {
        links.push({ href: a.getAttribute('href'), label: a.textContent.trim(), active: a.classList.contains('active') });
      });
      if (links.length) return { title: 'In this section', links: links };
    }
    var nav = document.getElementById('admin-nav-links');
    if (nav) {
      nav.querySelectorAll('a[href]').forEach(function (a) {
        var group = a.closest('.admin-nav-group');
        var groupLabel = group ? group.querySelector('summary').textContent.trim() : '';
        links.push({ href: a.getAttribute('href'), label: a.textContent.trim(), group: groupLabel, active: a.classList.contains('active') });
      });
    }
    return { title: 'Menu', links: links };
  }

  function buildMenu(pop) {
    var data = menuLinks();
    pop.innerHTML = '';
    var head = document.createElement('p');
    head.className = 'ph-menu-title';
    head.textContent = data.title;
    pop.appendChild(head);
    var here = window.location.pathname + window.location.search;
    var lastGroup = null;
    data.links.forEach(function (l) {
      if (l.group && l.group !== lastGroup) {
        var g = document.createElement('p');
        g.className = 'ph-menu-group';
        g.textContent = l.group;
        pop.appendChild(g);
      }
      lastGroup = l.group || null;
      var a = document.createElement('a');
      a.href = l.href;
      a.textContent = l.label;
      if (l.group) a.className = 'is-sub';
      if (l.active || l.href === here) a.classList.add('is-active');
      pop.appendChild(a);
    });
    if (!data.links.length) {
      var none = document.createElement('p');
      none.className = 'ph-menu-group';
      none.textContent = 'No other pages here.';
      pop.appendChild(none);
    }
  }

  function closeMenus(except) {
    document.querySelectorAll('.ph-banner.is-menu-open').forEach(function (b) {
      if (b === except) return;
      b.classList.remove('is-menu-open');
      var btn = b.querySelector('.ph-menu-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      var pop = b.querySelector('.ph-menu-pop');
      if (pop) pop.hidden = true;
    });
  }

  // Shrink to fit (a real request: "Shrink to fit... make it to where
  // the titles are well centered and mostly on 1 line, maybe 2 if really
  // needed"). Back and Menu get the same width so the title sits in the
  // true middle; then the title shrinks until it fits on one line, and
  // only drops to two lines when one line would be too small to read.
  // Words never split mid-word.
  function fit(banner) {
    if (!banner || !banner.isConnected) return;
    var back = banner.querySelector('.ph-back');
    var menu = banner.querySelector('.ph-menu-btn');
    var center = banner.querySelector('.ph-center');
    var h1 = banner.querySelector('.ph-title');
    if (!back || !menu || !center || !h1) return;
    banner.style.removeProperty('--ph-side');
    banner.style.setProperty('--ph-side', Math.max(back.offsetWidth, menu.offsetWidth) + 'px');
    h1.style.fontSize = '';
    h1.style.whiteSpace = '';
    h1.classList.remove('is-two-line');
    var base = Math.round(parseFloat(window.getComputedStyle(h1).fontSize) || 24);
    var phone = window.innerWidth <= 860;
    // Does the title fit in `lines` lines at this size? (measured, not
    // guessed - the browser lays it out each try)
    function fits(size, lines) {
      h1.style.fontSize = size + 'px';
      var lh = parseFloat(window.getComputedStyle(h1).lineHeight) || size * 1.15;
      return h1.scrollWidth <= h1.clientWidth + 1 && h1.scrollHeight <= lh * lines + 2;
    }
    var size;
    // One line, as big as fits, down to a readable floor.
    h1.style.whiteSpace = 'nowrap';
    for (size = base; size >= (phone ? 16 : 22); size -= 1) if (fits(size, 1)) return;
    // Otherwise two lines.
    h1.style.whiteSpace = '';
    h1.classList.add('is-two-line');
    for (size = base; size > 12; size -= 1) if (fits(size, 2)) return;
    h1.style.fontSize = '12px';
  }
  function fitAll() {
    document.querySelectorAll('.ph-banner').forEach(fit);
  }

  function build() {
    var main = document.getElementById('main-content');
    if (!main) return;
    // Portal pages only (the portal layouts give <main> .admin-main).
    if (!main.classList.contains('admin-main')) return;
    var h1 = findTitle(main);
    if (!h1) return;
    // A save can bring back a plain title next to the old banner - the
    // new title wins, the old banner goes.
    main.querySelectorAll('.ph-banner').forEach(function (old) { old.remove(); });

    var title = h1.textContent.replace(/\s+/g, ' ').trim();
    var path = window.location.pathname.replace(/\/+$/, '') || '/';
    var banner = document.createElement('div');
    var look = styleFor(path, title);
    banner.className = 'ph-banner ph-style-' + look + (look === 2 || look === 4 ? ' is-dark' : ' is-light');
    if (look === 4) loadScriptFont();
    banner.setAttribute('data-page-banner', '');

    // Back
    var backLink = ownBackLink(main, h1);
    var back = document.createElement('a');
    back.className = 'ph-back';
    back.innerHTML = svgIcon('arrow-right') + '<span>Back</span>';
    if (backLink) {
      back.href = backLink.getAttribute('href');
      var line = backLink.parentElement;
      if (line && line !== main && line.textContent.trim() === backLink.textContent.trim()) line.classList.add('ph-hidden-back');
      else backLink.classList.add('ph-hidden-back');
    } else {
      back.href = home;
      back.addEventListener('click', function (e) { goBack(e, false); });
    }
    if (path === home && !backLink) back.classList.add('is-home');

    // Picture + title
    var art = document.createElement('span');
    art.className = 'ph-art';
    art.setAttribute('aria-hidden', 'true');
    art.textContent = iconFor(path + ' ' + title);

    var center = document.createElement('div');
    center.className = 'ph-center';

    // Menu
    var menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'ph-menu-btn';
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.setAttribute('aria-label', 'Menu');
    menuBtn.innerHTML = '<span class="ph-burger" aria-hidden="true"><i></i><i></i><i></i></span><span class="ph-menu-label">Menu</span>';
    var pop = document.createElement('div');
    pop.className = 'ph-menu-pop';
    pop.hidden = true;
    menuBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = !banner.classList.contains('is-menu-open');
      closeMenus(banner);
      if (open) buildMenu(pop);
      banner.classList.toggle('is-menu-open', open);
      menuBtn.setAttribute('aria-expanded', String(open));
      pop.hidden = !open;
    });

    // Decorations: leaves, sparkles, waves.
    var deco = document.createElement('div');
    deco.className = 'ph-deco';
    deco.setAttribute('aria-hidden', 'true');
    deco.innerHTML = PAPER + leafBranch('ph-branch ph-branch-l', LEAF_GREEN) + leafBranch('ph-branch ph-branch-r', LEAF_GREEN) +
      (look === 1 || look === 3 ? leafBranch('ph-branch ph-branch-tr', LEAF_BLUE) : leafBranch('ph-branch ph-branch-tl', LEAF_GREEN)) +
      DECO_BY_STYLE[look] + WAVES[look];

    // Where the banner goes: where the title was, or in front of a
    // header row the title shared with other things (buttons etc).
    var anchor = h1;
    var parent = h1.parentElement;
    if (parent && parent !== main && parent.children.length > 1) {
      var disp = window.getComputedStyle(parent).display;
      if (disp.indexOf('flex') !== -1 || disp.indexOf('grid') !== -1) anchor = parent;
    }
    anchor.parentElement.insertBefore(banner, anchor);

    h1.classList.add('ph-title');
    center.appendChild(art);
    center.appendChild(h1);
    banner.appendChild(deco);
    banner.appendChild(back);
    banner.appendChild(center);
    banner.appendChild(menuBtn);
    banner.appendChild(pop);
    document.body.classList.add('has-page-banner');
    fit(banner);
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('.ph-menu-pop')) return;
    closeMenus(null);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenus(null); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
  // Saving a form swaps the page's <main> in place (background-save.js),
  // which puts the plain title back - rebuild the banner after that.
  document.addEventListener('background-save:updated', function () { setTimeout(build, 0); });
  // Refit when the screen size changes or the title fonts finish loading.
  var fitTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitAll, 80);
  });
  window.addEventListener('load', fitAll);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAll);
})();
