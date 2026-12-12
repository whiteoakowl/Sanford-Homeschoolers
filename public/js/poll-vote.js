// Tap a poll choice to vote right away (partials/chat-poll.ejs) - used by
// chat polls and announcement polls (a real request: "Add polls as an
// option for announcements"). The poll's own Vote button is only for when
// this script doesn't run. The new results replace the poll in place.
(function () {
  document.documentElement.classList.add('chat-js');
  document.addEventListener('change', function (e) {
    var input = e.target;
    if (!input.matches || !input.matches('[data-chat-poll-form] input[name="optionIds"]')) return;
    var form = input.closest('form');
    var params = new URLSearchParams();
    Array.prototype.forEach.call(form.querySelectorAll('input[name="optionIds"]:checked'), function (box) {
      params.append('optionIds', box.value);
    });
    var next = form.querySelector('input[name="next"]');
    if (next) params.set('next', next.value);
    fetch(form.getAttribute('action'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      body: params.toString(),
    })
      .then(function (r) {
        return r.json().then(function (data) {
          if (!r.ok || !data || !data.pollHtml) throw new Error((data && data.error) || 'Your vote did not save. Please try again.');
          return data;
        });
      })
      .then(function (data) {
        var tmp = document.createElement('div');
        tmp.innerHTML = data.pollHtml;
        var poll = form.closest('[data-chat-poll]');
        if (tmp.firstElementChild && poll) poll.replaceWith(tmp.firstElementChild);
      })
      .catch(function (err) { window.alert(err.message); });
  });
})();
