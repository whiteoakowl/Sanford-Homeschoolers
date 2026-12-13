// A real request: "All of the event and custom form themes should be the
// same size as the Halloween themes" - "No blurred wash filling. It should
// all match the image." Every theme header and picker thumbnail is the
// Halloween pictures' 533 x 196 shape, the picture filling it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { THEME_BANNERS } = require('../utils/formThemes');

const css = fs.readFileSync(path.join(__dirname, '../public/css/styles.css'), 'utf8');

test('the Halloween pictures are 533 x 196', () => {
  const h = THEME_BANNERS.find((b) => b.key === 'halloween_moon_ghosts');
  assert.equal(h.width / h.height, 533 / 196);
});

test('every theme header picture fills the Halloween shape - no blurred wash', () => {
  assert.match(css, /\.cf-hero\.has-banner \.cf-hero-img \{ aspect-ratio: 533 \/ 196; object-fit: cover;/);
  assert.match(css, /\.cfe-theme-img \{[^}]*aspect-ratio: 533 \/ 196; object-fit: cover;/);
  assert.doesNotMatch(css, /--cf-hero-pic|cfe-theme-pic\b|cfe-theme-card\.is-wide/);
});

test('the picker gives every theme the same size thumbnail (no extra-wide cards)', () => {
  const html = ejs.render(fs.readFileSync(path.join(__dirname, '../views/partials/theme-picker.ejs'), 'utf8'), {
    presets: [{ key: 'none', label: 'None', image: null, primaryColor: '#000' }, ...THEME_BANNERS.map((b) => ({ ...b }))],
    categories: require('../utils/formThemes').THEME_CATEGORIES,
    selected: 'none', radioAttrs: '', ariaLabel: 'Theme',
  });
  assert.doesNotMatch(html, /is-wide/);
  assert.equal((html.match(/class="cfe-theme-img"/g) || []).length, THEME_BANNERS.length);
});

test('the apple pictures show their apples (the left end), not the plain middle', () => {
  for (const k of ['apple_harvest', 'apple_orchard']) {
    assert.match(css, new RegExp(`\\.cf-hero-img\\[src\\$="/${k}\\.jpg"\\][^{]*\\{ object-position: left center; \\}`));
    assert.match(css, new RegExp(`\\.cfe-theme-img\\[src\\$="/${k}\\.jpg"\\]`));
  }
});
