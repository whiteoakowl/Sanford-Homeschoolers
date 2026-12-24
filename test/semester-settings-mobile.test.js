// A real request: "Semester settings should all fit on mobile screen."
// On a phone each semester is a stacked block (no table columns to push
// past the edge), with Days / Fees Due labeled from data-label.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('semester list stacks into blocks on a phone, with labeled Days / Fees Due lines', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
  const block = css.slice(css.indexOf('"Semester settings should all fit on mobile screen"'));
  assert.match(block, /@media \(max-width: 640px\) \{[\s\S]*?\.semester-list-table thead \{ display: none; \}/);
  assert.match(block, /\.semester-list-table tbody tr:not\(\.semester-edit-row\) \{\s*display: grid;/);
  assert.match(block, /\.semester-list-table td\[data-label\]::before \{ content: attr\(data-label\) ": ";/);
  const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'semester-manager.ejs'), 'utf8');
  assert.match(view, /data-label="Days"/);
  assert.match(view, /data-label="Fees Due"/);
});
