// Real requests: "Make co-op member counts on co-op admin portal homepage
// look like the member counts on the homepage for main admin portal" and
// "If the default semester is only one day it will only show counts for
// the one day, not two."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-dash-semester-days-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admin-dash-semester-days-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClassSchedule } = require('../utils/classSchedule');
const { setActiveKioskSemesterId } = require('../utils/kioskSettings');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

test('Co-op Admin homepage shows Main Admin-style counts only for the default semester\'s days', async () => {
  const { lastInsertRowid: springId } = await db.prepare("INSERT INTO semesters (title) VALUES ('Wednesday Only Spring')").run();
  await createClassSchedule({ title: 'Wednesday Only Spring - Wednesday', dayOfWeek: 'wednesday', semesterId: springId });
  await setActiveKioskSemesterId(springId);

  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const res = await request(app).get('/admin').set('Cookie', login.headers['set-cookie']);
  assert.equal(res.status, 200);
  assert.match(res.text, /<h2>Wednesday Members<\/h2>/);
  assert.doesNotMatch(res.text, /<h2>Monday Members<\/h2>/, 'Monday is not in the default semester');
  assert.match(res.text, /class="mah-card member-counts-card coop-member-counts-card"/);
  assert.match(res.text, /class="mah-member-label">Parents</);
});
