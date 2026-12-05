// Shows which file was picked (Take Picture or Upload File) and clears the
// other input so only one receipt is sent.
document.addEventListener('change', (e) => {
  const input = e.target;
  if (!(input instanceof HTMLInputElement) || !input.hasAttribute('data-receipt-input')) return;
  const form = input.closest('form');
  if (!form) return;
  form.querySelectorAll('[data-receipt-input]').forEach((other) => {
    if (other !== input) other.value = '';
  });
  const chosen = form.querySelector('[data-receipt-chosen]');
  if (chosen) chosen.textContent = input.files && input.files[0] ? `Selected: ${input.files[0].name}` : 'No file chosen yet.';
});
