// A real request: "Main admin portal event editing add a button for view
// event to view how members see the event." The event editor gets a
// View Event button opening /events/:id?preview=1, which also shows a
// draft to a Main Admin (with a preview note) but never to members.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-events-view-event-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admin-events-view-event-test-uploads-${process.pid}`);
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
  return { cookie, csrfToken };
}

test('event editor has a View Event button that previews even a draft for Main Admin only', async () => {
  const admin = await loginAsMainAdmin();
  const createRes = await request(app).post('/main-admin/events').set('Cookie', admin.cookie).type('form')
    .send({ title: 'View Event Draft', startsAt: '2027-10-20T10:00', _csrf: admin.csrfToken });
  const eventId = Number(/\/main-admin\/events\/(\d+)\/builder/.exec(createRes.headers.location)[1]);

  const builder = await request(app).get(`/main-admin/events/${eventId}/builder?tab=details`).set('Cookie', admin.cookie);
  assert.match(builder.text, new RegExp(`href="/events/${eventId}\\?preview=1" target="_blank" rel="noopener" class="roster-action-btn">View Event<`));

  const preview = await request(app).get(`/events/${eventId}?preview=1`).set('Cookie', admin.cookie);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /View Event Draft/);
  assert.match(preview.text, /Preview: this event is a draft/);

  const anonymous = await request(app).get(`/events/${eventId}?preview=1`);
  assert.equal(anonymous.status, 404);
});

// A real request: "Date and time on parent portal event view should be
// formatted like the rest of the site" - registration opens showed as
// "2027-01-01 08:00:00".
test('event page shows registration opening as M-D-YYYY h:mmam', async () => {
  const db = require('../db');
  const id = (await db.prepare("INSERT INTO events (title, starts_at, status, registration_opens_at) VALUES ('Opens Later', '2099-04-10 14:00:00', 'published', '2099-01-01 08:00:00') RETURNING id").get()).id;
  const admin = await loginAsMainAdmin();
  const page = await request(app).get(`/events/${id}`).set('Cookie', admin.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Registration opens 1-1-2099 8:00am\./);
  assert.doesNotMatch(page.text, /2099-01-01 08:00:00/);
});

// A real request: "This is how event details should look for parents"
// plus "Upload these event photos as stock image choices for events" and
// "The event banners should have the event title on them, do not show the
// normal page header for all pages on the event view page."
test('event page: one card with the event banner (title on it), no normal page header, six Event Banners themes', async () => {
  const db = require('../db');
  const { THEME_BANNERS, THEME_CATEGORIES } = require('../utils/formThemes');
  const eventKeys = THEME_BANNERS.filter((b) => b.category === 'events').map((b) => b.key);
  assert.deepEqual(eventKeys, ['international_day', 'science_fair', 'talent_show', 'nature_field_trip', 'art_workshop', 'harvest_festival']);
  assert.equal(THEME_CATEGORIES[0].label, 'Event Banners');

  const themed = (await db.prepare("INSERT INTO events (title, starts_at, status, theme_preset, what_to_bring, include_what_to_bring) VALUES ('Spring Hike', '2099-04-10 14:00:00', 'published', 'nature_field_trip', 'Water bottle\nPacked lunch', 1) RETURNING id").get()).id;
  const plain = (await db.prepare("INSERT INTO events (title, starts_at, status) VALUES ('Plain Party', '2099-04-11 14:00:00', 'published') RETURNING id").get()).id;
  const admin = await loginAsMainAdmin();

  const a = await request(app).get(`/events/${themed}`).set('Cookie', admin.cookie);
  assert.match(a.text, /<article class="event-sheet has-theme" data-no-page-banner/);
  assert.match(a.text, /class="cf-hero has-banner event-theme-banner cf-font-sans is-dark is-event-pic is-title-right"/);
  assert.match(a.text, /<h1 class="cf-title">Spring Hike<\/h1>/);
  assert.match(a.text, /<ul class="event-sheet-checklist">[\s\S]*Water bottle[\s\S]*Packed lunch/);

  const b = await request(app).get(`/events/${plain}`).set('Cookie', admin.cookie);
  assert.match(b.text, /<article class="event-sheet" data-no-page-banner/);
  assert.match(b.text, /<div class="event-sheet-title"><h1>Plain Party<\/h1><\/div>/);
});
