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
    return presets[0] || { key: 'none', image: null, dark: false };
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

  // The description box is the document editor now (rich-description.js),
  // so its value is HTML: shown formatted, minus anything scriptable.
  function setRich(stage, selector, html) {
    var node = stage.querySelector(selector);
    if (!node) return;
    var doc = new DOMParser().parseFromString('<div>' + (html || '') + '</div>', 'text/html');
    doc.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach(function (n) { n.remove(); });
    doc.querySelectorAll('*').forEach(function (n) {
      Array.prototype.slice.call(n.attributes).forEach(function (a) {
        if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name);
      });
    });
    var isHtml = /^\s*</.test(html || '');
    if (isHtml) node.innerHTML = doc.body.firstChild.innerHTML;
    else node.textContent = html || '';
    node.hidden = !(node.textContent.trim() || node.querySelector('img'));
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
    var showInput = form.querySelector('[name="showThemeArt"]');
    var banner = preset.image && (!showInput || showInput.checked) ? preset : null;
    var bgColor = val(form, 'backgroundColor');
    bgColor = HEX.test(bgColor || '') ? bgColor : null;
    var formStyle = val(form, 'formStyle') || 'card';
    var titleFont = val(form, 'titleFont') || 'theme';
    var font = titleFont !== 'theme' ? titleFont : preset.key === 'none' || preset.eventPic ? 'sans' : 'script';

    stage.style.setProperty('--cf-primary', val(form, 'themePrimaryColor') || '#2e6da4');
    stage.style.setProperty('--cf-radius', BUTTON_RADIUS[val(form, 'themeButtonStyle')] || BUTTON_RADIUS.rounded);
    if (bgColor) stage.style.setProperty('--cf-bg', bgColor);
    else stage.style.removeProperty('--cf-bg');
    stage.className = 'cf-stage cf-stage-' + formStyle + ' cf-font-' + font + (bgColor ? ' cf-stage-bg' : '');

    // The theme's header picture, title over it.
    var hero = stage.querySelector('[data-cf-hero]');
    var img = stage.querySelector('[data-cf-hero-img]');
    if (hero && img) {
      hero.classList.toggle('has-banner', !!banner);
      hero.classList.toggle('is-dark', !!(banner && banner.dark));
      hero.classList.toggle('is-event-pic', !!(banner && banner.eventPic));
      hero.classList.toggle('is-title-right', !!(banner && banner.titleSide === 'right'));
      if (banner) {
        hero.setAttribute('data-theme', banner.key);
        if (img.getAttribute('src') !== banner.image) img.setAttribute('src', banner.image);
        img.setAttribute('width', banner.width);
        img.setAttribute('height', banner.height);
        img.hidden = false;
      } else {
        hero.removeAttribute('data-theme');
        img.removeAttribute('src');
        img.hidden = true;
      }
    }

    var titleEl = stage.querySelector('[data-cf-preview-title-text]');
    if (titleEl && val(form, 'title') !== null) titleEl.textContent = val(form, 'title');
    if (val(form, 'subtitle') !== null) setText(stage, '[data-cf-preview-subtitle]', val(form, 'subtitle').trim());
    if (val(form, 'description') !== null) setRich(stage, '[data-cf-preview-description]', val(form, 'description').trim());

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
