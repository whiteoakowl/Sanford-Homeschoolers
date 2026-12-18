// A real request: "Change all of the themes for events and custom forms
// to these images. They must all be the same exact size." Every theme is
// a picture cut from the owner's banner sheets, exactly 800 x 200, and
// the header and picker thumbnail are that same 4:1 shape.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { THEME_BANNERS, THEME_CATEGORIES, LEGACY_THEME_KEYS } = require('../utils/formThemes');

// The width and height in a JPEG's start-of-frame marker.
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error('no size');
}

const css = fs.readFileSync(path.join(__dirname, '../public/css/styles.css'), 'utf8');

test('every theme picture is exactly 800 x 200', () => {
  assert.equal(THEME_BANNERS.length, 91);
  for (const b of THEME_BANNERS) {
    const { width, height } = jpegSize(fs.readFileSync(path.join(__dirname, '../public', b.image)));
    assert.deepEqual([width, height, b.width, b.height], [800, 200, 800, 200], b.key);
  }
});

test('no leftover picture files, and every category has themes', () => {
  const files = fs.readdirSync(path.join(__dirname, '../public/img/themes')).sort();
  assert.deepEqual(files, THEME_BANNERS.map((b) => `${b.key}.jpg`).sort());
  for (const c of THEME_CATEGORIES) assert.ok(THEME_BANNERS.some((b) => b.category === c.key), c.key);
});

test('old theme keys point at a current picture', () => {
  const keys = new Set(THEME_BANNERS.map((b) => b.key));
  for (const [oldKey, to] of Object.entries(LEGACY_THEME_KEYS)) {
    assert.ok(!keys.has(oldKey), oldKey);
    assert.ok(keys.has(to), `${oldKey} -> ${to}`);
  }
});

test('the header and picker thumbnail are the pictures\' 4:1 shape - no blurred wash', () => {
  assert.match(css, /\.cf-hero\.has-banner \.cf-hero-img \{ aspect-ratio: 4 \/ 1; object-fit: cover;/);
  assert.match(css, /\.cfe-theme-img \{[^}]*aspect-ratio: 4 \/ 1; object-fit: cover;/);
  assert.doesNotMatch(css, /--cf-hero-pic|cfe-theme-pic\b|cfe-theme-card\.is-wide/);
});

test('the picker gives every theme the same size thumbnail', () => {
  const html = ejs.render(fs.readFileSync(path.join(__dirname, '../views/partials/theme-picker.ejs'), 'utf8'), {
    presets: [{ key: 'none', label: 'None', image: null, primaryColor: '#000' }, ...THEME_BANNERS.map((b) => ({ ...b }))],
    categories: THEME_CATEGORIES, selected: 'none', radioAttrs: '', ariaLabel: 'Theme',
  });
  assert.doesNotMatch(html, /is-wide/);
  assert.equal((html.match(/class="cfe-theme-img"/g) || []).length, THEME_BANNERS.length);
});
