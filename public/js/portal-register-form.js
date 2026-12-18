// Public self-registration form (views/portal-register.ejs) - lets a
// family add any number of "Child" blocks the same way the admin-entered
// Membership Form does (see public/js/membership-form.js, the pattern
// this mirrors), plus a per-child "give this student their own portal
// login" checkbox that reveals/hides that child's own email+password
// fields. Unlike membership-form.js's children (always at least one
// block), a child block here is entirely optional, so there's no
// "hide the remove button on the last block" rule - any number,
// including zero, is a valid submission.
(function () {
  const form = document.getElementById('portal-register-form');
  if (!form) return;

  const childrenList = document.getElementById('register-children');
  const addChildBtn = document.getElementById('add-child-btn');
  const template = document.getElementById('register-child-template');
  let childIndex = childrenList ? childrenList.querySelectorAll('[data-child-block]').length : 0;

  // A real request: "Put double title back but it should say parent/
  // guardian #2, #3 etc. Same for children" - every child lives in this
  // one dynamic list with no separate "Child #1" elsewhere on the page
  // (unlike an additional parent, continuing on from the Parent/Guardian
  // section above - see renumberAdults below), so numbering here starts
  // at #1. Recomputed from each block's own DOM position (not the
  // array `index` baked into its field names, which never shifts once a
  // block is removed) so removing one from the middle of the list closes
  // the gap instead of leaving a missing number behind.
  function renumberChildren() {
    if (!childrenList) return;
    childrenList.querySelectorAll('[data-child-block]').forEach((block, i) => {
      const title = block.querySelector('[data-child-title]');
      if (title) title.textContent = 'Child #' + (i + 1);
    });
  }

  function bindLoginToggle(block) {
    const toggle = block.querySelector('[data-child-login-toggle]');
    const fields = block.querySelector('[data-child-login-fields]');
    if (!toggle || !fields) return;
    toggle.addEventListener('change', () => {
      fields.hidden = !toggle.checked;
    });
  }

  function bindRemove(block) {
    const btn = block.querySelector('.register-remove-child');
    if (btn) btn.addEventListener('click', () => { block.remove(); renumberChildren(); });
  }

  if (childrenList) {
    childrenList.querySelectorAll('[data-child-block]').forEach((block) => {
      bindLoginToggle(block);
      bindRemove(block);
    });
    renumberChildren();
  }

  if (addChildBtn && template && childrenList) {
    addChildBtn.addEventListener('click', () => {
      const html = template.innerHTML.split('__INDEX__').join(String(childIndex));
      childIndex++;
      const wrapper = document.createElement('div');
      wrapper.innerHTML = html.trim();
      const block = wrapper.firstElementChild;
      childrenList.appendChild(block);
      bindLoginToggle(block);
      bindRemove(block);
      renumberChildren();
    });
  }

  // A real request: "There is a +child button. There should also be an
  // add adult button." Same clone-a-<template> pattern as the children
  // block above, plus the "Address is the same" checkbox's own show/hide
  // (partials/register-adult-fields.ejs's own data-adult-same-address-
  // toggle/data-adult-address-fields) - no server round-trip needed to
  // hide those fields, same as a child's own login-fields toggle.
  const adultsList = document.getElementById('register-adults');
  const addAdultBtn = document.getElementById('add-adult-btn');
  const adultTemplate = document.getElementById('register-adult-template');
  let adultIndex = adultsList ? adultsList.querySelectorAll('[data-adult-block]').length : 0;

  // A real request: "Put double title back but it should say parent/
  // guardian #2, #3 etc." - numbering starts at #2 since the
  // Parent/Guardian section at the top of the form is implicitly #1.
  // Same DOM-position-based recompute as renumberChildren above, for the
  // same "stays correct after a block is removed from the middle of the
  // list" reason.
  function renumberAdults() {
    if (!adultsList) return;
    adultsList.querySelectorAll('[data-adult-block]').forEach((block, i) => {
      const title = block.querySelector('[data-adult-title]');
      if (title) title.textContent = 'Parent/Guardian #' + (i + 2);
    });
  }

  function bindSameAddressToggle(block) {
    const toggle = block.querySelector('[data-adult-same-address-toggle]');
    const fields = block.querySelector('[data-adult-address-fields]');
    if (!toggle || !fields) return;
    toggle.addEventListener('change', () => {
      fields.hidden = toggle.checked;
    });
  }

  // A real request: "For add an adult, also add check box for give this
  // parent their own portal log in" - same show/hide pattern as a
  // child's own bindLoginToggle above.
  function bindAdultLoginToggle(block) {
    const toggle = block.querySelector('[data-adult-login-toggle]');
    const fields = block.querySelector('[data-adult-login-fields]');
    if (!toggle || !fields) return;
    toggle.addEventListener('change', () => {
      fields.hidden = !toggle.checked;
    });
  }

  function bindRemoveAdult(block) {
    const btn = block.querySelector('.register-remove-adult');
    if (btn) btn.addEventListener('click', () => { block.remove(); renumberAdults(); });
  }

  if (adultsList) {
    adultsList.querySelectorAll('[data-adult-block]').forEach((block) => {
      bindSameAddressToggle(block);
      bindAdultLoginToggle(block);
      bindRemoveAdult(block);
    });
    renumberAdults();
  }

  if (addAdultBtn && adultTemplate && adultsList) {
    addAdultBtn.addEventListener('click', () => {
      const html = adultTemplate.innerHTML.split('__INDEX__').join(String(adultIndex));
      adultIndex++;
      const wrapper = document.createElement('div');
      wrapper.innerHTML = html.trim();
      const block = wrapper.firstElementChild;
      adultsList.appendChild(block);
      bindSameAddressToggle(block);
      bindAdultLoginToggle(block);
      bindRemoveAdult(block);
      renumberAdults();
    });
  }
})();

// "Be able to add policies that are initiated to the membership form like
// the co-op enrollment fee form. Also add the signature features" - a
// checked policy shows the signer's initials (from the typed signature
// name, else the parent's own name), and the signature preview follows
// the chosen style. Same behavior as views/accounting-enrollment-policies.ejs.
(function () {
  var form = document.getElementById('portal-register-form');
  if (!form) return;
  var nameInput = form.querySelector('[name="signatureName"]');
  var select = form.querySelector('.enrollment-signature-select');
  var preview = form.querySelector('.enrollment-signature-preview');
  function initialsOf(text) {
    return (text || '').split(/[\s-]+/).filter(function (w) { return /[A-Za-z]/.test(w); })
      .map(function (w) { return w.replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase(); }).join('').slice(0, 4);
  }
  function currentInitials() {
    var typed = nameInput ? initialsOf(nameInput.value) : '';
    if (typed) return typed;
    var first = form.querySelector('[name="firstName"]');
    var last = form.querySelector('[name="lastName"]');
    return initialsOf(((first && first.value) || '') + ' ' + ((last && last.value) || ''));
  }
  function paintInitials() {
    form.querySelectorAll('.enrollment-policy-check').forEach(function (label) {
      var box = label.querySelector('input');
      label.querySelector('.enrollment-policy-initials').textContent = box.checked ? currentInitials() : '';
      label.classList.toggle('is-checked', box.checked);
    });
  }
  function paintSignature() {
    if (!preview || !select) return;
    var opt = select.options[select.selectedIndex];
    if (opt) preview.style.fontFamily = opt.getAttribute('data-font');
    preview.textContent = nameInput ? nameInput.value : '';
  }
  form.addEventListener('change', paintInitials);
  form.addEventListener('input', function (e) {
    if (e.target && /^(signatureName|firstName|lastName)$/.test(e.target.name)) { paintInitials(); paintSignature(); }
  });
  if (select) select.addEventListener('change', paintSignature);
  paintInitials();
  paintSignature();
})();
