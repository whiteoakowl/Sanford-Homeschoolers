// A real request: "Spring Monday should not be in the dropdown. It has
// been deleted under semesters. Check all portals where the class
// schedule shows up."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `deleted-semester-day-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `deleted-semester-day-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, listScheduleCombos } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('a day removed from a semester stays out of every Semester / Day dropdown', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  let page = await request(app).get('/admin/schedule?tab=settings').set('Cookie', cookie);
  const csrf = csrfOf(page.text);

  await request(app).post('/admin/schedule/semesters').set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Spring Gone', days: ['monday', 'wednesday'] });
  const spring = await db.prepare("SELECT id FROM semesters WHERE title = 'Spring Gone'").get();
  await createClass({ day: 'monday', hourPosition: 1, className: 'Leftover Spring Monday', room: 'House 1', semesterId: spring.id });
  assert.ok((await listScheduleCombos()).some((c) => c.label === 'Spring Gone - Monday'));

  // Remove Monday from Spring under Settings > Semesters.
  await request(app).post(`/admin/schedule/semesters/${spring.id}/update`).set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Spring Gone', days: ['wednesday'] });

  // Saving Edit Schedule Grids from that semester's Monday grid must not
  // bring Spring Monday back.
  await request(app).post('/admin/class-schedule/monday/edit').set('Cookie', cookie).type('form').send({ _csrf: csrf, semesterId: String(spring.id), labels: ['10:00am'], startTimes: [''], endTimes: [''], gridSemesterId: String(spring.id) });

  const pages = [
    '/admin/schedule?tab=monday',
    '/admin/schedule?tab=wednesday',
    `/admin/schedule?tab=monday&semesterId=${spring.id}`,
    '/admin/volunteers/wednesday/manage',
    '/admin/volunteers/wednesday/teams',
    '/admin/volunteers/wednesday/risk',
    '/admin/setup/wednesday/manage',
    '/admin/setup/wednesday/assignments',
    '/admin/setup/wednesday/tasks',
    '/admin/rosters',
    '/admin/lesson-plans/approval',
  ];
  for (const url of pages) {
    page = await request(app).get(url).set('Cookie', cookie);
    assert.ok(page.status === 200 || page.status === 302, `${url} -> ${page.status}`);
    if (page.status === 200) {
      assert.doesNotMatch(page.text, />\s*Spring Gone - Monday\s*</, `${url} still lists Spring Gone - Monday`);
    }
  }
  assert.ok(!(await listScheduleCombos({ includeUnlabeledClasses: true })).some((c) => c.semesterId === spring.id && c.day === 'monday'));
  assert.ok((await listScheduleCombos()).some((c) => c.label === 'Spring Gone - Wednesday'), 'Wednesday is still there');
  assert.ok(!(await listScheduleCombos()).some((c) => c.label === 'Monday'), 'no plain no-semester Monday comes back either');
});
