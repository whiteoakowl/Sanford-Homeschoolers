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
  var scriptFontLoaded = false;
  function loadScriptFont() {
    if (scriptFontLoaded) return;
    scriptFontLoaded = true;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Pacifico&display=swap';
    document.head.appendChild(link);
  }

  function findTitle(main) {
    var all = main.querySelectorAll('h1');
    for (var i = 0; i < all.length; i++) {
      var h = all[i];
      if (h.closest('[data-no-page-banner], dialog, template, .print-only, .print-header, .ph-banner, .cf-stage, .event-theme-hero, .cfe-topbar, [hidden]')) continue;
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
    deco.innerHTML = '<span class="ph-leaf ph-leaf-l">🌿</span><span class="ph-leaf ph-leaf-r">🌿</span><span class="ph-leaf ph-leaf-t">🌿</span>' +
      DECO_BY_STYLE[look] +
      '<svg class="ph-wave" viewBox="0 0 1000 60" preserveAspectRatio="none"><path class="ph-wave-sand" d="M0 34 C 180 10, 330 52, 520 30 S 860 8, 1000 26 L1000 60 L0 60 Z"/><path class="ph-wave-sea" d="M0 46 C 200 26, 360 62, 560 42 S 880 30, 1000 40 L1000 60 L0 60 Z"/></svg>';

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
})();
