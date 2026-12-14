// A real request: "Website editor. If i click edit text it won't actually
// let me click on the text and type or erase." The selection frame sat on
// top of the text, so a click on the text ended editing; on phones the
// settings sheet also covered it. (Checked in a real browser, desktop and
// phone, while fixing.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const canvas = read('public/js/site-editor/canvas.js');
const css = read('public/css/site-editor.css');

test('while editing text, the selection frame lets clicks through to the text', () => {
  assert.match(canvas, /h\('div\.wxe-bounds' \+ \(sel\.length > 1 \? '\.is-multi' : ''\) \+ \(S\.editingText \? '\.is-editing' : ''\)/);
  assert.match(css, /\.wxe-bounds\.is-editing \{\s*pointer-events: none;/);
  assert.match(css, /\.wxe-el \[contenteditable="true"\] \{[^}]*-webkit-user-select: text;[^}]*user-select: text;/);
});

test('phones: the settings sheet steps aside while editing and the cursor starts at the end', () => {
  const start = canvas.slice(canvas.indexOf('export function startTextEdit'), canvas.indexOf('function textKeys'));
  assert.match(start, /document\.body\.classList\.add\('wxe-editing-text'\)/);
  assert.match(start, /scrollIntoView\(\{ block: 'center' \}\)/);
  assert.match(start, /matchMedia\('\(max-width: 767px\)'\)\.matches\) range\.collapse\(false\)/);
  const end = canvas.slice(canvas.indexOf('export function endTextEdit'));
  assert.match(end, /document\.body\.classList\.remove\('wxe-editing-text'\)/);
  const phone = css.slice(css.indexOf('.wxe-inspector.is-empty { display: none; }'));
  assert.match(phone, /^\.wxe-inspector\.is-empty \{ display: none; \}\n {2}body\.wxe-editing-text \.wxe-inspector \{ display: none; \}/);
});
