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

// A real request, with a picture of desktop and mobile headers: "Change
// all page title bars to these images exactly. All portal homepages do
// not need them. They should have the old style just a title, no menu."
test('one cream look: leaves, sparkles, dotted line, Back and Menu pills', () => {
  const css = read('public/css/styles.css');
  assert.match(css, /\.ph-banner \{[^}]*border: 1\.5px solid #2c4a7c;[^}]*background: #fdf8ec;/);
  for (const cls of ['ph-branch', 'ph-dots', 'ph-edge', 'ph-sparkles', 'ph-back', 'ph-menu-btn']) assert.match(css, new RegExp(`\\.${cls} \\{`), cls);
  assert.doesNotMatch(css, /\.ph-style-\d/, 'the four old looks are gone');
  const js = read('public/js/page-header-banner.js');
  assert.doesNotMatch(js, /ph-art|styleFor/);
  assert.match(js, /leafBranch\('ph-branch ph-branch-l'\) \+ leafBranch\('ph-branch ph-branch-r'\)/);
  assert.match(js, /sparkles\('ph-sparkles-l', SPARKS_LEFT\)/);
});

test('portal homepages get the banner only around their Hello greeting, with no Back or Menu', () => {
  const src = read('public/js/page-header-banner.js');
  const start = src.indexOf('  var HOMEPAGES = [');
  const end = src.indexOf('  // A leaf branch');
  const ctx = { home: '/parent' };
  vm.runInNewContext(src.slice(start, end) + '\nthis.isHomepage = isHomepage;', ctx);
  for (const p of ['/admin', '/main-admin', '/parent', '/parent/family-school', '/teacher', '/student', '/portal']) assert.equal(ctx.isHomepage(p), true, p);
  for (const p of ['/main-admin/events', '/admin/members', '/parent/classes', '/teacher/classes/3']) assert.equal(ctx.isHomepage(p), false, p);
  assert.match(src, /var homeMode = isHomepage\(path\);/);
  assert.match(src, /homeMode \? main\.querySelector\('h1\[data-home-banner-title\]'\)/);
  assert.match(read('public/css/styles.css'), /\.ph-banner-home \.ph-back,\s*\.ph-banner-home \.ph-menu-btn \{ display: none; \}/);
});

// A real bug report: "pdf and print bleed onto 2nd page" - a print
// preview's screen-only title must not be pulled into a banner (that
// moved it out of its .no-print box, so it printed).
test('print preview titles are left alone', () => {
  assert.match(read('public/js/page-header-banner.js'), /h\.closest\('[^']*\.print-preview-header, \.no-print,[^']*'\)/);
});

// A real request: "Shrink the back button and menu button by half. This
// should give more room for the page titles to be larger and fit on only
// two rows wherever possible."
test('Back and Menu are half size and the title may take two lines to be bigger', () => {
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
  const rule = (sel) => (css.match(new RegExp(`\\n${sel.replace(/\./g, '\\.')} \\{([^}]*)\\}`)) || [])[1] || '';
  assert.match(rule('.ph-back'), /padding: 0\.28rem 0\.6rem;[\s\S]*font-size: 0\.78rem/);
  assert.match(rule('.ph-menu-btn'), /padding: 0\.32rem 0\.7rem;[\s\S]*font-size: 0\.78rem/);
  const js = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'page-header-banner.js'), 'utf8');
  assert.match(js, /two >= one \+/);
});
