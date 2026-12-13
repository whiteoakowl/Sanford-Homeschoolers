// Website editor on phones: an always-visible scroll bar in its own
// gutter down the right of the canvas - a real request: "Website editor
// mobile make sure there is a scroll bar on the right so that its easier
// to scroll the page without accidentally clicking on features".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('phone editor mounts the right-edge scroll bar beside the canvas', () => {
  const main = read('public/js/site-editor/main.js');
  assert.match(main, /import \{ mountScrollbar \} from '\.\/scrollbar\.js';/);
  assert.match(main, /if \(isPhone\(\)\) \{\s*mountScrollbar\(workspace, body\);/);
  const bar = read('public/js/site-editor/scrollbar.js');
  assert.match(bar, /export function mountScrollbar\(workspace, host\)/);
  assert.match(bar, /setPointerCapture/);
  assert.match(bar, /workspace\.scrollTop =/);
});

test('scroll bar shows only on phones, in a gutter the canvas leaves free', () => {
  const css = read('public/css/site-editor.css');
  assert.match(css, /\.wxe-vscroll \{ display: none; \}/);
  const phone = css.slice(css.lastIndexOf('@media (max-width: 767px)'));
  assert.match(phone, /\.wxe-workspace \{ padding-right: 46px; \}/);
  assert.match(phone, /\.wxe-vscroll \{[^}]*display: block;[^}]*width: 36px;[^}]*touch-action: none;/);
});
