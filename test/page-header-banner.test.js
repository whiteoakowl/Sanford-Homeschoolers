// A real request: "Make this the page header for all pages/subpages on
// every portal" + "There are four page header choices in the image. Use
// all 4 throughout the site." public/js/page-header-banner.js wraps each
// portal page's title in the banner; both portal layouts load it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('both portal layouts load the page header banner', () => {
  assert.match(read('views/partials/admin-nav.ejs'), /<script src="\/js\/page-header-banner\.js" data-home="\/admin"><\/script>/);
  assert.match(read('views/partials/portal-nav.ejs'), /<script src="\/js\/page-header-banner\.js" data-home="<%= backLinkHome \|\| '\/portal' %>"><\/script>/);
});

test('every one of the four looks has its styles', () => {
  const css = read('public/css/styles.css');
  for (const n of [1, 2, 3, 4]) assert.match(css, new RegExp(`\\.ph-style-${n} \\{`), `look ${n}`);
  assert.match(css, /\.ph-style-4 h1\.ph-title \{ font-family: 'Pacifico'/);
});

test('sections get the look picked for them', () => {
  // Pull styleFor out of the script and run it on its own.
  const src = read('public/js/page-header-banner.js');
  const start = src.indexOf('  var STYLES = [');
  const end = src.indexOf('  var DECO_BY_STYLE');
  const ctx = {};
  vm.runInNewContext(src.slice(start, end) + '\nthis.styleFor = styleFor;', ctx);
  const cases = [
    ['/main-admin/events', 'Calendar', 1],
    ['/admin', 'Dashboard', 1],
    ['/admin/schedule', 'Class Schedules', 2],
    ['/admin/logs', 'Absence/Late Form Log', 2],
    ['/admin/members', 'Members', 3],
    ['/main-admin/accounting', 'Accounting', 3],
    ['/main-admin/name-tags', 'Design', 4],
    ['/main-admin/forms', 'Custom Forms', 4],
  ];
  for (const [p, title, look] of cases) assert.equal(ctx.styleFor(p, title), look, `${p} -> look ${look}`);
});

// A real bug report: "pdf and print bleed onto 2nd page" - a print
// preview's screen-only title must not be pulled into a banner (that
// moved it out of its .no-print box, so it printed).
test('print preview titles are left alone', () => {
  assert.match(read('public/js/page-header-banner.js'), /h\.closest\('[^']*\.print-preview-header, \.no-print,[^']*'\)/);
});
