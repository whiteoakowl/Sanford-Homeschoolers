// Member Schedules name grid (views/admin-schedule.ejs) - a real request:
// "When you click on a name the page should not refresh the schedule
// should simply appear." Clicking a name fetches just that family's
// schedules (?fragment=1) and swaps them in below the grid; clicking the
// open name again closes it. The address bar follows along, so a reload
// or a shared link opens the same family. Plain links still work if this
// script never runs.
(function () {
  var grid = document.querySelector('.ms-name-grid');
  var box = document.getElementById('ms-open');
  if (!grid || !box) return;

  function familyKey(href) {
    try {
      return new URL(href, window.location.href).searchParams.get('open') || '';
    } catch (e) {
      return '';
    }
  }

  // Each name's link opens its family; the open name's link closes it.
  function setOpen(openKey) {
    grid.querySelectorAll('.ms-name-link').forEach(function (a) {
      var key = a.dataset.key;
      var isOpen = key === openKey;
      a.classList.toggle('is-open', isOpen);
      if (isOpen) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  }

  grid.querySelectorAll('.ms-name-link').forEach(function (a) {
    a.dataset.key = a.dataset.key || familyKey(a.href);
  });

  var pending = null;
  grid.addEventListener('click', function (e) {
    var link = e.target.closest('.ms-name-link');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    var key = link.dataset.key;
    var closing = link.classList.contains('is-open');
    var url = new URL(window.location.href);
    if (closing) url.searchParams.delete('open');
    else url.searchParams.set('open', key);
    url.hash = '';
    window.history.replaceState(null, '', url.toString());

    if (closing) {
      setOpen('');
      box.innerHTML = '';
      return;
    }
    setOpen(key);
    box.setAttribute('aria-busy', 'true');
    var fetchUrl = new URL(url.toString());
    fetchUrl.searchParams.set('fragment', '1');
    var request = (pending = fetch(fetchUrl.toString(), { credentials: 'same-origin', headers: { Accept: 'text/html' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (html) {
        if (request !== pending) return;
        box.innerHTML = html;
        box.removeAttribute('aria-busy');
        if (window.refitScheduleCards) window.refitScheduleCards(box);
        box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch(function () {
        // Fall back to a normal page load if the fetch fails.
        window.location.href = link.href;
      }));
  });
})();
