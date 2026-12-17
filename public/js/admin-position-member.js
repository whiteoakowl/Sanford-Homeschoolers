// Main Admin > Settings > Admins: picking a member under "Add Another
// Member" fills in that member's saved email and phone.
(function () {
  document.querySelectorAll('[data-admin-position-member]').forEach(function (select) {
    select.addEventListener('change', function () {
      var form = select.closest('form');
      var opt = select.options[select.selectedIndex];
      var email = form.querySelector('[data-admin-position-email]');
      var phone = form.querySelector('[data-admin-position-phone]');
      if (email) email.value = (opt && opt.getAttribute('data-email')) || '';
      if (phone) phone.value = (opt && opt.getAttribute('data-phone')) || '';
    });
  });
})();
