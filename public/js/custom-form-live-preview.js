// Main Admin > Forms editor, Design tab: every theme / color / background
// / style / font / title change redraws the preview form right away, no
// Save needed first. Mirrors utils/customForms.js themeView (the server
// draws the saved version the same way) - change one, change the other.
(function () {
  if (window.__customFormLivePreviewInstalled) return;
  window.__customFormLivePreviewInstalled = true;

  var BUTTON_RADIUS = { rounded: '10px', square: '4px', pill: '999px' };
  var HEX = /^#[0-9a-f]{6}$/i;

  var presets = [];
  try {
    var el = document.getElementById('cf-theme-presets');
    if (el) presets = JSON.parse(el.textContent);
  } catch (err) {
    presets = [];
  }
  function presetByKey(key) {
    for (var i = 0; i < presets.length; i += 1) if (presets[i].key === key) return presets[i];
    return presets[0] || { key: 'none', emoji: '', art: [], bg: null, dark: false };
  }

  function val(form, name) {
    var input = form.querySelector('[name="' + name + '"]');
    if (!input) return null;
    if (input.type === 'radio') {
      var checked = form.querySelector('[name="' + name + '"]:checked');
      return checked ? checked.value : null;
    }
    if (input.type === 'checkbox') return input.checked;
    return input.value;
  }

  function setText(stage, selector, text) {
    var node = stage.querySelector(selector);
    if (!node) return;
    node.textContent = text || '';
    node.hidden = !text;
  }

  function syncPreview(form) {
    var stage = document.querySelector('[data-cf-stage]');
    if (!stage) return;
    var preset = presetByKey(val(form, 'themePreset'));
    var showArtInput = form.querySelector('[name="showThemeArt"]');
    var showArt = preset.key !== 'none' && (!showArtInput || showArtInput.checked);
    var bgColor = val(form, 'backgroundColor');
    bgColor = HEX.test(bgColor || '') ? bgColor : null;
    var formStyle = val(form, 'formStyle') || 'card';
    var titleFont = val(form, 'titleFont') || 'theme';
    var font = titleFont !== 'theme' ? titleFont : preset.key === 'none' ? 'sans' : 'script';

    stage.style.setProperty('--cf-primary', val(form, 'themePrimaryColor') || '#2e6da4');
    stage.style.setProperty('--cf-radius', BUTTON_RADIUS[val(form, 'themeButtonStyle')] || BUTTON_RADIUS.rounded);
    if (showArt && preset.bg) stage.style.setProperty('--cf-bg', 'linear-gradient(160deg, ' + preset.bg.join(', ') + ')');
    else if (bgColor) stage.style.setProperty('--cf-bg', bgColor);
    else stage.style.removeProperty('--cf-bg');

    stage.className = 'cf-stage cf-stage-' + formStyle + ' cf-font-' + font +
      (showArt || bgColor ? ' cf-stage-bg' : '') + (showArt ? ' cf-stage-art' : '') + (showArt && preset.dark ? ' cf-stage-dark' : '');

    var art = stage.querySelector('[data-cf-art]');
    if (art) {
      var items = showArt ? [preset.emoji].concat(preset.art || [], (preset.art || []).slice(0, 2)).filter(Boolean) : [];
      art.innerHTML = '';
      items.forEach(function (emoji, i) {
        var span = document.createElement('span');
        span.className = 'cf-art-item cf-art-' + i;
        span.textContent = emoji;
        art.appendChild(span);
      });
    }

    var emojiEl = stage.querySelector('[data-cf-preview-emoji]');
    if (emojiEl) {
      emojiEl.textContent = preset.emoji || '';
      emojiEl.hidden = !(preset.emoji && !showArt);
    }
    var titleEl = stage.querySelector('[data-cf-preview-title-text]');
    if (titleEl && val(form, 'title') !== null) titleEl.textContent = val(form, 'title');
    if (val(form, 'subtitle') !== null) setText(stage, '[data-cf-preview-subtitle]', val(form, 'subtitle').trim());
    if (val(form, 'description') !== null) setText(stage, '[data-cf-preview-description]', val(form, 'description').trim());

    form.querySelectorAll('[data-cfe-theme-radio]').forEach(function (radio) {
      var card = radio.closest('.cfe-theme-card');
      if (card) card.classList.toggle('is-selected', radio.checked);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = document.querySelector('[data-cf-settings-form]');
    if (!form) return;
    form.addEventListener('input', function () { syncPreview(form); });
    form.addEventListener('change', function (e) {
      // Picking a theme also picks its button color (still changeable).
      if (e.target.matches('[data-cfe-theme-radio]')) {
        var color = e.target.getAttribute('data-primary-color');
        var colorInput = form.querySelector('[data-cf-primary-color-input]');
        if (color && colorInput) colorInput.value = color;
      }
      syncPreview(form);
    });
    form.addEventListener('click', function (e) {
      var swatch = e.target.closest('[data-cfe-swatch]');
      if (!swatch) return;
      var colorInput = form.querySelector('[data-cf-primary-color-input]');
      if (colorInput) colorInput.value = swatch.getAttribute('data-cfe-swatch');
      syncPreview(form);
    });
  });
})();
