// A real request: "all print buttons should still automatically go to a
// print preview page that shows a real 1 page document view of the page
// with another print button at the top to actually send it to your
// devices printer."
//
// Pages whose Print icon used to print the live page (accounting pages,
// Parent class registration) open themselves with ?print=1 instead; the
// server marks that with printPreview (partials/head.ejs loads this file).
// Here the page's content is placed on a letter-size sheet (.print-page,
// shrunk to fit narrow screens by print-auto.js) under a bar with Back
// and Print. Everything hidden when printing (.no-print) is hidden here
// too, so the sheet shows exactly what prints.
(function () {
  function build() {
    var main = document.getElementById('main-content');
    if (!main || main.querySelector('.print-preview-mode-sheet')) return;
    document.body.classList.add('print-preview-mode');

    var sheet = document.createElement('div');
    sheet.className = 'print-page print-preview-mode-sheet';
    while (main.firstChild) sheet.appendChild(main.firstChild);

    var back = new URL(window.location.href);
    back.searchParams.delete('print');
    var bar = document.createElement('div');
    bar.className = 'print-preview-mode-bar no-print';
    var backP = document.createElement('p');
    backP.className = 'subtitle';
    var backA = document.createElement('a');
    backA.href = back.pathname + back.search;
    backA.innerHTML = '&larr; Back';
    backA.addEventListener('click', function (e) {
      // Opened in its own tab: close it to return; otherwise go back.
      if (window.opener && !window.opener.closed) {
        e.preventDefault();
        window.close();
      }
    });
    backP.appendChild(backA);
    var head = document.createElement('div');
    head.className = 'print-preview-header';
    var h1 = document.createElement('h1');
    h1.textContent = (document.title || 'Print').replace(/\s*[|·–—-]\s*Sanford Homeschoolers.*$/i, '') + ' — Print Preview';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'roster-action-btn print-action-btn';
    btn.textContent = 'Print';
    btn.addEventListener('click', function () { window.print(); });
    head.appendChild(h1);
    head.appendChild(btn);
    bar.appendChild(backP);
    bar.appendChild(head);

    // The group header at the top of the sheet, as on every printout.
    if (!sheet.querySelector('.print-header')) {
      var ph = document.createElement('div');
      ph.className = 'print-header';
      var img = document.createElement('img');
      img.src = '/img/logo.webp';
      img.alt = '';
      var txt = document.createElement('div');
      var t1 = document.createElement('p');
      t1.className = 'print-header-title';
      t1.textContent = 'Sanford Homeschoolers';
      var t2 = document.createElement('p');
      t2.className = 'print-header-sub';
      var pageH1 = sheet.querySelector('h1');
      t2.textContent = pageH1 ? pageH1.textContent.trim() : h1.textContent.replace(/ \u2014 Print Preview$/, '');
      txt.appendChild(t1);
      txt.appendChild(t2);
      ph.appendChild(img);
      ph.appendChild(txt);
      sheet.insertBefore(ph, sheet.firstChild);
    }

    main.appendChild(bar);
    main.appendChild(sheet);
    window.dispatchEvent(new Event('resize'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
