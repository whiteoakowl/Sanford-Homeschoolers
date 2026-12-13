// Real requests: the portal top bar from "Header 4" (blue strip with
// Contact/Help and social media icons, orange bar with logo + main pages
// + portal and profile icons) and "Social media links are setup under
// main admin portal" (Main Admin > Settings > Social Media), which also
// feed the public site footer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `social-links-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `social-links-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken, page };
}

test('portal top bar: one orange bar (no blue strip) with main pages, then Settings/Help/portal/profile icons', async () => {
  const { page } = await loginAsMainAdmin();
  assert.match(page.text, /<header class="admin-page-corner-actions phdr no-print">/);
  assert.doesNotMatch(page.text, /phdr-strip/);
  const nav = /<nav class="phdr-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(page.text)[1];
  assert.doesNotMatch(nav, />(Home|Co-op Classes|Training)<\/a>/);
  assert.match(nav, />Events<\/a>/);
  assert.match(nav, />Chat<\/a>/);
  assert.match(page.text, /<div class="phdr-icons">[\s\S]*#icon-gear[\s\S]*#icon-help-circle[\s\S]*href="\/portal"[\s\S]*href="\/portal\/profile\?portal=main_admin"/);
  // Phones keep their own icon row.
  assert.match(page.text, /<div class="admin-mobile-topbar">/);
});

test('Main Admin > Settings > Social Media saves links shown in the portal bar and public footer', async () => {
  const admin = await loginAsMainAdmin();
  const hub = await request(app).get('/main-admin/settings').set('Cookie', admin.cookie);
  assert.match(hub.text, /href="\/main-admin\/settings\/social"/);

  const form = await request(app).get('/main-admin/settings/social').set('Cookie', admin.cookie);
  assert.equal(form.status, 200);
  assert.match(form.text, /name="facebook"/);
  assert.match(form.text, /name="instagram"/);
  assert.match(form.text, /name="youtube"/);

  const bad = await request(app).post('/main-admin/settings/social').set('Cookie', admin.cookie).type('form')
    .send({ facebook: 'facebook.com/nope', _csrf: admin.csrfToken });
  assert.match(bad.headers.location, /error=Facebook/);

  const save = await request(app).post('/main-admin/settings/social').set('Cookie', admin.cookie).type('form')
    .send({ facebook: 'https://facebook.com/coop', instagram: 'https://instagram.com/coop', youtube: '', _csrf: admin.csrfToken });
  assert.match(save.headers.location, /notice=/);

  const portal = await request(app).get('/main-admin').set('Cookie', admin.cookie);
  assert.match(portal.text, /<div class="phdr-icons">[\s\S]*phdr-social-link" href="https:\/\/facebook\.com\/coop"[\s\S]*phdr-social-link" href="https:\/\/instagram\.com\/coop"/);
  assert.doesNotMatch(portal.text, /title="YouTube"/);

  const pub = await request(app).get('/events');
  assert.match(pub.text, /<ul class="pf-social">[\s\S]*href="https:\/\/facebook\.com\/coop"/);
});
