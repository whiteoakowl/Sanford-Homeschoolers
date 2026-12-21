// A real request: "This should be the footer on all public pages" - an
// orange card with the logo and name, Quick Links, Get In Touch and
// Follow Us (public/js/site-render.js renderFooter). The site's own pages
// render it from the site document; the app's other public pages print
// the same footer through views/partials/public-footer.ejs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `public-footer-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `public-footer-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const R = require('../public/js/site-render');
const { normalizeDoc } = require('../utils/siteBuilder');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

test('footer card has the four columns when everything is filled in', () => {
  const html = R.renderFooter({
    site: { orgName: 'Sanford Homeschoolers', contactEmail: 'hello@example.org' },
    header: { logoUrl: '/img/logo.png' },
    footer: { address: '1 Main St, Sanford NC', facebook: 'https://facebook.com/x', instagram: 'https://instagram.com/x', youtube: 'https://youtube.com/x' },
    pages: [{ slug: 'co-op-classes', title: 'Co-op Classes', sections: [] }],
  }, { year: 2026 });
  assert.match(html, /<footer class="pf-footer"><div class="pf-card pf-cols-4">/);
  assert.match(html, /<p class="pf-name">Sanford Homeschoolers<\/p>/);
  assert.match(html, /<h2 class="pf-heading">Quick Links<\/h2>/);
  for (const [label, url] of [['Home', '/'], ['Co-op Classes', '/co-op-classes']]) {
    assert.match(html, new RegExp(`<a href="${url}">${label}</a>`));
  }
  assert.match(html, /href="mailto:hello@example\.org"[^>]*>.*Email Us/);
  assert.match(html, /google\.com\/maps\/search\/\?api=1&amp;query=1%20Main%20St/);
  assert.match(html, /aria-label="Facebook"/);
  assert.match(html, /aria-label="Instagram"/);
  assert.match(html, /aria-label="YouTube"/);
  assert.match(html, /&copy; 2026 Sanford Homeschoolers\. All rights reserved\./);
});

test('blank contact/social columns are left off the live site but hinted in the designer', () => {
  const doc = { site: { orgName: 'Co-op' }, footer: {}, pages: [] };
  const live = R.renderFooter(doc, { year: 2026 });
  assert.match(live, /pf-cols-2/);
  assert.doesNotMatch(live, /Get In Touch|Follow Us/);
  const editor = R.renderFooter(doc, { year: 2026, editor: true });
  assert.match(editor, /Get In Touch[\s\S]*Add an email and address/);
  assert.match(editor, /Follow Us[\s\S]*Main Admin &gt; Settings &gt; Social Media/);
});

test('custom quick links and footer fields survive saving the site', () => {
  const { doc } = normalizeDoc({ pages: [], footer: { links: [{ label: 'Join', url: '/register' }, { label: 'Bad', url: 'javascript:alert(1)' }], address: '5 Oak', facebook: 'https://facebook.com/coop', youtube: 'not a url' } });
  assert.deepEqual(doc.footer.links, [{ label: 'Join', url: '/register' }]);
  assert.equal(doc.footer.address, '5 Oak');
  assert.equal(doc.footer.facebook, 'https://facebook.com/coop');
  assert.equal(doc.footer.youtube, undefined);
});

test('public pages end with the footer; portal pages do not', async () => {
  for (const url of ['/', '/events', '/login', '/register']) {
    const res = await request(app).get(url);
    assert.equal(res.status, 200, url);
    assert.match(res.text, /<footer class="pf-footer"/, `${url} should have the footer`);
    assert.match(res.text, /\/css\/public-footer\.css/, `${url} should load the footer styles`);
  }
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const admin = await request(app).get('/main-admin').set('Cookie', login.headers['set-cookie']);
  assert.equal(admin.status, 200);
  assert.doesNotMatch(admin.text, /class="pf-footer"/);
});

// A real request: "Footer the line should be a little lower to give space
// between the logo and line" - on phones the logo row's padding must beat
// the generic .pf-col padding (same media query, later rule).
test('phone footer leaves space between the logo and the line under it', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'public-footer.css'), 'utf8');
  const phone = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(phone, /\.pf-col\.pf-brand \{[^}]*padding: 0 0 20px;[^}]*border-bottom: 2px solid var\(--pf-line\);/);
});

test('Quick Links are only the public pages - no log in, events, hidden, members-only or landing pages', () => {
  const doc = {
    site: { orgName: 'Co-op' },
    footer: {},
    menu: [{ type: 'page', pageId: 'c' }, { type: 'page', pageId: 'b' }],
    pages: [
      { id: 'h', isHome: true, slug: 'home', title: 'Home' },
      { id: 'b', slug: 'community', title: 'Community' },
      { id: 'c', slug: 'classes', title: 'Co-op Classes' },
      { id: 'd', slug: 'pricing', title: 'Pricing' },
      { id: 'e', slug: 'events', title: 'Events', app: 'events' },
      { id: 'f', slug: 'secret', title: 'Secret', hidden: true },
      { id: 'g', slug: 'members', title: 'Members', access: 'members' },
      { id: 'l', slug: 'join-now', title: 'Join Now', type: 'landing' },
    ],
  };
  const links = R.footerQuickLinks(doc, doc.footer);
  assert.deepEqual(links.map((l) => l.url), ['/', '/classes', '/community', '/pricing']);
  const html = R.renderFooter(doc, { year: 2026 });
  assert.doesNotMatch(html, /href="\/(login|events|secret|members|join-now)"/);
  // Typed links to non-public pages are dropped.
  const typed = R.footerQuickLinks(doc, { links: [{ label: 'Training', url: '/login' }, { label: 'Events', url: '/events' }, { label: 'Pricing', url: '/pricing' }] });
  assert.deepEqual(typed, [{ label: 'Pricing', url: '/pricing' }]);
});

// A real request: "Kiosk pages do not need the footer at all."
test('kiosk pages (body.kiosk) hide the public footer', () => {
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'css', 'public-footer.css'), 'utf8');
  assert.match(css, /body\.kiosk > \.pf-footer \{ display: none; \}/);
});
