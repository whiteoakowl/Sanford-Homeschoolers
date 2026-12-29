// A real request: "In the public homepage editing. Should be able to edit
// all pages that have been created in the app, rearrange features, add
// text. Everything you can do to public homepages. Obviously some
// features won't be able to be changed but some can." Each app page
// (Events, Photos, Business Directory, Classifieds, Publications) is a
// page in the site editor with its live content in one locked section;
// whatever the admin adds above/below it shows on the real page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `site-app-pages-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `site-app-pages-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const site = require('../utils/siteBuilder');
const R = require('../public/js/site-render');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const textEl = (id, html, y) => ({ id, type: 'text', name: 'Text', layout: { desktop: { x: 60, y, w: 860, h: 60 } }, props: { tag: 'p', textStyle: 'p', html }, style: {} });

test('every app page is in the editor with a locked live section that can\'t hold elements, and its address is fixed', () => {
  const { doc } = site.normalizeDoc({ pages: [{ id: 'p_home00001', title: 'Home', slug: 'home', isHome: true, sections: [] }] });
  for (const a of R.APP_PAGES) {
    const p = doc.pages.find((x) => x.app === a.key);
    assert.ok(p, a.key);
    assert.equal(p.slug, a.slug);
    assert.equal(p.isHome, false);
    assert.equal(p.sections.filter((s) => s.app === a.key).length, 1);
  }
  const events = doc.pages.find((p) => p.app === 'events');
  events.slug = 'something-else';
  events.sections[0].elements = [textEl('e_sneaky001', 'x', 0)];
  events.sections.push({ ...events.sections[0], id: 's_dupslot01' });
  const again = site.normalizeDoc(doc).doc.pages.find((p) => p.app === 'events');
  assert.equal(again.slug, 'events');
  assert.equal(again.sections.filter((s) => s.app).length, 1, 'one live section only');
  assert.equal(again.sections.find((s) => s.app).elements.length, 0, 'nothing inside the live section');
  assert.equal(site.normalizeDoc(doc).doc.pages.filter((p) => p.isHome).length, 1);
});

test('text added above and below the Events live content shows on /events for visitors, not inside a member portal', async () => {
  const st = await site.getState();
  const doc = site.normalizeDoc(st.draft).doc;
  const events = doc.pages.find((p) => p.app === 'events');
  const slot = events.sections.find((s) => s.app === 'events');
  events.sections = [
    { id: 's_above0001', name: 'Intro', height: { desktop: 160 }, bg: { type: 'color' }, elements: [textEl('e_above0001', 'Welcome to our events!', 40)] },
    slot,
    { id: 's_below0001', name: 'Outro', height: { desktop: 160 }, bg: { type: 'color' }, elements: [textEl('e_below0001', 'Questions? Contact us.', 40)] },
  ];
  const saved = await site.saveDraft(doc, st.rev);
  assert.ok(!saved.conflict);

  const before = await request(app).get('/events');
  assert.doesNotMatch(before.text, /Welcome to our events!/, 'nothing shows until it is published');
  await site.publish(null, 'test');

  const page = await request(app).get('/events');
  assert.equal(page.status, 200);
  const main = /<main id="main-content"[^]*<\/main>/.exec(page.text)[0];
  const iAbove = main.indexOf('Welcome to our events!');
  const iBelow = main.indexOf('Questions? Contact us.');
  assert.ok(iAbove > -1 && iBelow > iAbove, 'above and below, in order');
  assert.match(page.text, /<link rel="stylesheet" href="\/css\/site\.css(?:\?v=[0-9a-f]+)?" \/>/);
  assert.doesNotMatch(main, /wx-app-slot/, 'the gray placeholder is only in the editor');

  // A signed-in parent sees Events inside Parent Portal, without them.
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, is_primary_parent, active) VALUES ('Ev Parent', 'ev-p', 'parent', 1, 1) RETURNING id").get()).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'ev@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const parent = request.agent(app);
  await parent.post('/login').type('form').send({ email: 'ev@example.com', password: 'testpassword123' });
  const portalView = await parent.get('/events?portal=parent');
  assert.doesNotMatch(portalView.text, /Welcome to our events!/);

  // The editor preview shows the locked placeholder in its place.
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const preview = await admin.get(`/main-admin/website/preview/${events.id}`);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /Event calendar and events list/);
  assert.match(preview.text, /Welcome to our events!/);
});
