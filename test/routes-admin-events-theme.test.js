// A real request: "Add custom themes for event settings as well" - the
// event builder's Settings tab gets the same theme picker custom forms
// use (utils/customForms.js THEME_PRESETS), saved by POST
// /main-admin/events/:id/theme and shown as a themed banner on the
// event's own page (/events/:id).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-events-theme-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admin-events-theme-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const { THEME_PRESETS } = require('../utils/customForms');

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
  return { cookie, csrfToken };
}

async function createPublishedEvent(admin, title) {
  const createRes = await request(app).post('/main-admin/events').set('Cookie', admin.cookie).type('form')
    .send({ title, startsAt: '2027-10-20T10:00', _csrf: admin.csrfToken });
  const eventId = Number(/\/main-admin\/events\/(\d+)\/builder/.exec(createRes.headers.location)[1]);
  await request(app).post(`/main-admin/events/${eventId}/status`).set('Cookie', admin.cookie).type('form')
    .send({ status: 'published', _csrf: admin.csrfToken });
  return eventId;
}

test('Settings tab shows every theme, Plain selected by default', async () => {
  const admin = await loginAsMainAdmin();
  const eventId = await createPublishedEvent(admin, 'Theme Picker Event');
  const page = await request(app).get(`/main-admin/events/${eventId}/builder?tab=settings`).set('Cookie', admin.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Event Theme/);
  assert.match(page.text, new RegExp(`action="/main-admin/events/${eventId}/theme"`));
  const radios = page.text.match(/name="themePreset" value="[^"]+" data-event-theme-radio/g) || [];
  assert.equal(radios.length, THEME_PRESETS.length);
  assert.match(page.text, /name="themePreset" value="none" data-event-theme-radio checked/);
});

test('saving a theme shows a themed banner on the event page; Plain removes it', async () => {
  const admin = await loginAsMainAdmin();
  const eventId = await createPublishedEvent(admin, 'Spooky Party');

  const plain = await request(app).get(`/events/${eventId}`).set('Cookie', admin.cookie);
  assert.equal(plain.status, 200);
  assert.doesNotMatch(plain.text, /class="cf-hero has-banner event-theme-banner/);

  const save = await request(app).post(`/main-admin/events/${eventId}/theme`).set('Cookie', admin.cookie).type('form')
    .send({ themePreset: 'halloween', titleFont: 'serif', _csrf: admin.csrfToken });
  assert.equal(save.status, 302);
  assert.match(save.headers.location, /tab=settings&themeSaved=1#event-theme$/);

  const settings = await request(app).get(`/main-admin/events/${eventId}/builder?tab=settings&themeSaved=1`).set('Cookie', admin.cookie);
  assert.match(settings.text, /class="alert alert-success event-theme-saved">Theme saved\.</);
  assert.match(settings.text, /name="themePreset" value="halloween" data-event-theme-radio checked/);
  assert.match(settings.text, /<option value="serif" selected>Serif<\/option>/);

  const themed = await request(app).get(`/events/${eventId}`).set('Cookie', admin.cookie);
  assert.match(themed.text, /class="cf-hero has-banner event-theme-banner cf-font-serif"[^>]*data-event-theme="halloween">\s*<img class="cf-hero-img" src="\/img\/themes\/halloween\.jpg(?:\?v=[0-9a-f]+)?"/);
  assert.match(themed.text, /<h1 class="cf-title">Spooky Party<\/h1>/);
  // One title on the page - the one over the picture.
  assert.equal((themed.text.match(/<h1[ >]/g) || []).length, 1);

  await request(app).post(`/main-admin/events/${eventId}/theme`).set('Cookie', admin.cookie).type('form')
    .send({ themePreset: 'none', _csrf: admin.csrfToken });
  const back = await request(app).get(`/events/${eventId}`).set('Cookie', admin.cookie);
  assert.doesNotMatch(back.text, /class="cf-hero has-banner event-theme-banner/);
});

test('an unknown theme or font falls back to Plain / Match Theme', async () => {
  const admin = await loginAsMainAdmin();
  const eventId = await createPublishedEvent(admin, 'Bad Theme Event');
  await request(app).post(`/main-admin/events/${eventId}/theme`).set('Cookie', admin.cookie).type('form')
    .send({ themePreset: 'not-a-theme', titleFont: 'comic', _csrf: admin.csrfToken });
  const row = await require('../utils/events').getEvent(eventId);
  assert.equal(row.theme_preset, 'none');
  assert.equal(row.theme_title_font, 'theme');
});

test('saving other Settings keeps the theme', async () => {
  const admin = await loginAsMainAdmin();
  const eventId = await createPublishedEvent(admin, 'Keep Theme Event');
  await request(app).post(`/main-admin/events/${eventId}/theme`).set('Cookie', admin.cookie).type('form')
    .send({ themePreset: 'sunflower_fields', _csrf: admin.csrfToken });
  await request(app).post(`/main-admin/events/${eventId}/permissions`).set('Cookie', admin.cookie).type('form')
    .send({ isPublicEvent: '1', _csrf: admin.csrfToken });
  const row = await require('../utils/events').getEvent(eventId);
  assert.equal(row.theme_preset, 'sunflower_fields');
});

test('Duplicate Event copies the theme', async () => {
  const admin = await loginAsMainAdmin();
  const eventId = await createPublishedEvent(admin, 'Copy Me');
  await request(app).post(`/main-admin/events/${eventId}/theme`).set('Cookie', admin.cookie).type('form')
    .send({ themePreset: 'christmas', titleFont: 'serif', _csrf: admin.csrfToken });
  const dup = await request(app).post(`/main-admin/events/${eventId}/duplicate`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrfToken });
  const newId = Number(/\/main-admin\/events\/(\d+)\/builder/.exec(dup.headers.location)[1]);
  assert.notEqual(newId, eventId);
  const row = await require('../utils/events').getEvent(newId);
  assert.equal(row.theme_preset, 'christmas');
  assert.equal(row.theme_title_font, 'serif');
});
