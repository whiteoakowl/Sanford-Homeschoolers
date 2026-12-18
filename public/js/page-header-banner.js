// Page header banner - the page title bar on every portal page. A real
// request (with a picture of six desktop and six mobile headers):
// "Change all page title bars to these images exactly. All portal
// homepages do not need them. They should have the old style just a
// title, no menu." So: one cream bar with a thin navy outline, leaf
// branches at both ends, sparkles either side of a navy serif title, a
// dotted line and a soft rainbow edge along the bottom, a white Back pill
// on the left and an orange Menu pill on the right - the same on phones,
// just smaller.
//
// Every portal page already has one page title <h1> inside
// #main-content, so this wraps that heading in the banner instead of
// every view carrying its own copy. Loaded by partials/admin-nav.ejs and
// partials/portal-nav.ejs (data-home = that portal's home page, same as
// portal-back-link.js). A page opts out with data-no-page-banner on the
// heading or any wrapper around it; portal homepages never get one.
//
// Menu opens the current section's subpages (the same links as the
// orange bar's subpage popup) when the page has them, otherwise the
// portal's own sidebar links.
(function () {
  var script = document.currentScript;
  var home = (script && script.getAttribute('data-home')) || '/portal';

  // Portal homepages keep their plain title (no banner, no Menu).
  var HOMEPAGES = ['/admin', '/main-admin', '/parent', '/parent/family-school', '/teacher', '/student', '/portal'];
  function isHomepage(path) {
    return path === home || HOMEPAGES.indexOf(path) !== -1;
  }

  // A leaf branch rising from the bottom corner (viewBox 70x130, base at
  // the bottom left): green, sage and blue leaves with a lilac leaf
  // curling out at the base, as in the picture.
  var LEAVES = [
    // cx, cy, angle, color, size
    [30, 118, 62, '#b89fd6', 1.15],
    [16, 110, -64, '#c7b2e0', 0.9],
    [28, 96, 40, '#86a462', 1],
    [17, 84, -40, '#6f92c2', 1],
    [31, 72, 34, '#a3bb80', 1],
    [20, 60, -34, '#86a462', 1.05],
    [33, 47, 30, '#8eabd4', 0.95],
    [23, 35, -26, '#a3bb80', 0.95],
    [32, 22, 22, '#86a462', 0.85],
    [27, 9, -4, '#9bb4d8', 0.75],
  ];
  function leafBranch(cls) {
    var out = '<svg class="' + cls + '" viewBox="0 0 60 130" aria-hidden="true">' +
      '<path d="M4 130 C 16 104, 22 70, 27 4" fill="none" stroke="#6f8a52" stroke-width="1.8" stroke-linecap="round" opacity="0.85"/>';
    LEAVES.forEach(function (l) {
      var dx = l[2] < 0 ? -9 : 9;
      out += '<path d="M0 -17 C 10 -9, 10 9, 0 17 C -10 9, -10 -9, 0 -17 Z M0 -15 L0 15" fill="' + l[3] + '" stroke="rgba(255,255,255,0.35)" stroke-width="0.8" opacity="0.85" transform="translate(' + (l[0] + dx) + ' ' + l[1] + ') rotate(' + l[2] + ') scale(' + l[4] + ')"/>';
    });
    return out + '</svg>';
  }

  // Four-point sparkles in orange, blue, green and lilac, in a small
  // cluster on each side of the title.
  var STAR = 'M0 -10 C 1 -2, 2 -1, 10 0 C 2 1, 1 2, 0 10 C -1 2, -2 1, -10 0 C -2 -1, -1 -2, 0 -10 Z';
  function sparkles(cls, stars) {
    var out = '<svg class="ph-sparkles ' + cls + '" viewBox="0 0 70 60" aria-hidden="true">';
    stars.forEach(function (st) {
      out += '<path d="' + STAR + '" fill="' + st[3] + '" transform="translate(' + st[0] + ' ' + st[1] + ') scale(' + st[2] + ')"/>';
    });
    return out + '</svg>';
  }
  var SPARKS_LEFT = [[20, 14, 1.05, '#e58a45'], [50, 26, 0.8, '#5f84bf'], [12, 44, 0.75, '#7f9e5c'], [40, 50, 0.55, '#b49ad3']];
  var SPARKS_RIGHT = [[22, 12, 0.8, '#7f9e5c'], [52, 22, 0.95, '#e58a45'], [30, 42, 1.1, '#5f84bf'], [60, 50, 0.6, '#b49ad3']];

  var titleFontLoaded = false;
  function loadTitleFont() {
    if (titleFontLoaded) return;
    titleFontLoaded = true;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Crimson+Pro:wght@600&display=swap';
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
      // A calendar's own previous-month arrow is not a page Back link.
      if (a.hasAttribute('data-nav-dir')) continue;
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
  // true middle; then the title is sized to fit (see below). Words never
  // split mid-word.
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
    // A later request: "give more room for the page titles to be larger
    // and fit on only two rows wherever possible." So the title takes
    // whichever is bigger - the largest size that fits on one line, or
    // the largest that fits on two (a tie stays on one line).
    var size;
    var one = 0;
    h1.style.whiteSpace = 'nowrap';
    for (size = base; size >= 12; size -= 1) if (fits(size, 1)) { one = size; break; }
    // Homepage greeting: always one line, a little under the largest
    // size that fits, so it sits comfortably inside the box ("Shrink the
    // text to fit nicely in the box").
    if (banner.classList.contains('ph-banner-home')) {
      h1.style.fontSize = Math.max(12, Math.floor((one || 12) * 0.9)) + 'px';
      return;
    }
    if (one === base) return;
    h1.style.whiteSpace = '';
    h1.classList.add('is-two-line');
    var two = 0;
    for (size = base; size > one; size -= 1) if (fits(size, 2)) { two = size; break; }
    // Two lines only when it gains real size; otherwise keep one line.
    if (two && two >= one + (phone ? 2 : 3)) { h1.style.fontSize = two + 'px'; return; }
    h1.classList.remove('is-two-line');
    h1.style.whiteSpace = 'nowrap';
    h1.style.fontSize = (one || 12) + 'px';
    if (!one) { h1.style.whiteSpace = ''; h1.classList.add('is-two-line'); }
  }
  function fitAll() {
    document.querySelectorAll('.ph-banner').forEach(fit);
  }

  function build() {
    var main = document.getElementById('main-content');
    if (!main) return;
    // Portal pages only (the portal layouts give <main> .admin-main).
    if (!main.classList.contains('admin-main')) return;
    var path = window.location.pathname.replace(/\/+$/, '') || '/';
    // Homepages: only their "Hello, Name" greeting gets the banner, without
    // Back or Menu (a later request: "Hello, member name on each homepage
    // should be in the same decorative page header on all other pages").
    var homeMode = isHomepage(path);
    var h1 = homeMode ? main.querySelector('h1[data-home-banner-title]') : findTitle(main);
    if (!h1) return;
    // A save can bring back a plain title next to the old banner - the
    // new title wins, the old banner goes.
    main.querySelectorAll('.ph-banner').forEach(function (old) { old.remove(); });
    loadTitleFont();

    var banner = document.createElement('div');
    banner.className = 'ph-banner' + (homeMode ? ' ph-banner-home' : '');
    banner.setAttribute('data-page-banner', '');

    // Back
    var backLink = homeMode ? null : ownBackLink(main, h1);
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

    // Sparkles either side of the title.
    var center = document.createElement('div');
    center.className = 'ph-center';
    var left = document.createElement('span');
    left.innerHTML = sparkles('ph-sparkles-l', SPARKS_LEFT);
    var right = document.createElement('span');
    right.innerHTML = sparkles('ph-sparkles-r', SPARKS_RIGHT);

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

    // Leaves at both ends, the dotted line and the rainbow edge.
    var deco = document.createElement('div');
    deco.className = 'ph-deco';
    deco.setAttribute('aria-hidden', 'true');
    deco.innerHTML = leafBranch('ph-branch ph-branch-l') + leafBranch('ph-branch ph-branch-r') +
      '<span class="ph-dots"></span><span class="ph-edge"></span>';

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
    center.appendChild(left.firstChild);
    center.appendChild(h1);
    center.appendChild(right.firstChild);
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
