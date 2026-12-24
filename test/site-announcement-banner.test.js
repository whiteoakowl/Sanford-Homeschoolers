// A real request: "Add a tag line at the top of the public website that
// says 3 days free trial! Rotating top banner."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `site-announcement-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `site-announcement-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const R = require('../public/js/site-render');
const siteBuilder = require('../utils/siteBuilder');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const bar = (announcement) => R.announcementBar({ header: { announcement } });

test('the announcement bar shows still, rotating or scrolling messages', () => {
  assert.equal(bar({ enabled: false, messages: ['Hi'] }), '');
  assert.match(bar({ enabled: true, text: 'Old single line' }), /class="wx-announcement"[^>]*>Old single line</);
  const rotate = bar({ enabled: true, messages: ['One', 'Two'], mode: 'rotate', interval: 4 });
  assert.match(rotate, /data-wx-ann-rotate="4"/);
  assert.match(rotate, /class="wx-ann-msg is-on">One</);
  assert.match(rotate, /class="wx-ann-msg" aria-hidden="true">Two</);
  const scroll = bar({ enabled: true, messages: ['3 days free trial!'], mode: 'scroll' });
  assert.match(scroll, /wx-ann-scroll/);
  assert.ok((scroll.match(/class="wx-ann-item"/g) || []).length >= 16, 'the track repeats so it loops seamlessly');
  assert.match(scroll, /wx-sr-only">3 days free trial!</);
  assert.match(bar({ enabled: true, messages: ['<b>x</b>'] }), /&lt;b&gt;/);
});

test('saved announcement settings are cleaned up', () => {
  const { doc } = siteBuilder.normalizeDoc({ header: { announcement: { enabled: true, messages: ['A', '', 'B'], mode: 'bogus', interval: 99, speed: 'warp' } } });
  const a = doc.header.announcement;
  assert.deepEqual(a.messages, ['A', 'B']);
  assert.equal(a.text, 'A');
  assert.equal(a.mode, 'rotate');
  assert.equal(a.interval, 20);
  assert.equal(a.speed, 'normal');
  const legacy = siteBuilder.normalizeDoc({ header: { announcement: { enabled: true, text: 'Just one' } } }).doc.header.announcement;
  assert.deepEqual(legacy.messages, ['Just one']);
  assert.equal(legacy.mode, 'static');
});

test('the public website shows "3 days free trial!" scrolling at the top, added once', async () => {
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /class="wx-announcement wx-ann-scroll"/);
  assert.match(res.text, /3 days free trial!/);

  // A message the admin already had showing stays, after the free trial.
  await db.prepare("DELETE FROM app_settings WHERE key = 'site_free_trial_banner_v1'").run();
  const row = await db.prepare('SELECT draft_json FROM site_builder_state WHERE id = 1').get();
  const doc = JSON.parse(row.draft_json);
  doc.header.announcement = { enabled: true, messages: ['Spring registration is open'], mode: 'static' };
  await db.prepare('UPDATE site_builder_state SET draft_json = ?, published_json = ? WHERE id = 1').run(JSON.stringify(doc), JSON.stringify(doc));
  assert.equal(await siteBuilder.addFreeTrialBannerOnce(), true);
  const after = JSON.parse((await db.prepare('SELECT published_json FROM site_builder_state WHERE id = 1').get()).published_json).header.announcement;
  assert.deepEqual(after.messages, ['3 days free trial!', 'Spring registration is open']);
  assert.equal(after.mode, 'scroll');
  assert.equal(await siteBuilder.addFreeTrialBannerOnce(), false);
});

test('in the site editor, clicking the announcement bar opens its settings', () => {
  const fsx = require('fs');
  const canvas = fsx.readFileSync(require('path').join(__dirname, '../public/js/site-editor/canvas.js'), 'utf8');
  const panels = fsx.readFileSync(require('path').join(__dirname, '../public/js/site-editor/panels.js'), 'utf8');
  assert.match(canvas, /wxe-chrome-ann[\s\S]{0,200}onclick: openBar/);
  assert.match(canvas, /emit\('panel', \{ name: 'design', tab: 'header', focus: 'announcement' \}\)/);
  assert.match(panels, /tagGroup\('announcement', group\(\s*'Announcement bar'/);
  assert.match(panels, /data-wxe-group="\$\{panelOpts\.focus\}"/);
});

test('the top banner also says families can join anytime, in the site blue, added once', async () => {
  await db.prepare("DELETE FROM app_settings WHERE key = 'site_join_anytime_banner_v1'").run();
  const row = await db.prepare('SELECT draft_json FROM site_builder_state WHERE id = 1').get();
  const doc = JSON.parse(row.draft_json);
  doc.header.announcement = { enabled: true, messages: ['3 days free trial!'], mode: 'scroll' };
  await db.prepare('UPDATE site_builder_state SET draft_json = ?, published_json = ? WHERE id = 1').run(JSON.stringify(doc), JSON.stringify(doc));
  assert.equal(await siteBuilder.addJoinAnytimeBannerOnce(), true);
  const after = JSON.parse((await db.prepare('SELECT published_json FROM site_builder_state WHERE id = 1').get()).published_json).header.announcement;
  assert.deepEqual(after.messages, ['3 days free trial!', 'Families are welcome to join anytime of the year!']);
  assert.equal(after.bg, 'theme:accent');
  assert.equal(after.mode, 'scroll');
  const res = await request(app).get('/');
  assert.match(res.text, /Families are welcome to join anytime of the year!/);
  assert.match(res.text, /class="wx-announcement wx-ann-scroll" style="background:var\(--hp-accent\);color:#ffffff;"/);
  // Run once only, so an admin's later edits stay.
  assert.equal(await siteBuilder.addJoinAnytimeBannerOnce(), false);
});
