// A real request: "add button that says copy link. When you click it
// will say copied and you will have copied the member link... to paste
// somewhere else to share" - one shared, event-delegated handler for any
// `[data-copy-link]` button anywhere in the app, rather than a one-off
// script per page.
(function () {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy-link]');
    if (!btn) return;
    const link = btn.dataset.copyLink;
    navigator.clipboard.writeText(link).then(() => {
      // An icon-only button (e.g. a document card's link icon) keeps its
      // icon: it shows a check and says "Copied!" in its tooltip instead.
      const use = btn.querySelector('svg use');
      if (use && !btn.textContent.trim()) {
        const icon = btn.dataset.copyLinkIcon || use.getAttribute('href');
        const title = btn.dataset.copyLinkTitle || btn.getAttribute('title') || '';
        btn.dataset.copyLinkIcon = icon;
        btn.dataset.copyLinkTitle = title;
        use.setAttribute('href', '#icon-check');
        btn.setAttribute('title', 'Copied!');
        btn.classList.add('is-copied');
        clearTimeout(btn.__copyLinkTimer);
        btn.__copyLinkTimer = setTimeout(() => {
          use.setAttribute('href', icon);
          btn.setAttribute('title', title);
          btn.classList.remove('is-copied');
        }, 2000);
        return;
      }
      const original = btn.dataset.copyLinkLabel || btn.textContent;
      btn.dataset.copyLinkLabel = original;
      btn.textContent = 'Copied!';
      clearTimeout(btn.__copyLinkTimer);
      btn.__copyLinkTimer = setTimeout(() => {
        btn.textContent = original;
      }, 2000);
    });
  });
})();
