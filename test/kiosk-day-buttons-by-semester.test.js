// A real request: "Remove Monday buttons from kiosk pages. It will now
// simply show a day button for whatever is created in the schedule and then
// the selected settings for which semesters the kiosk screen is showing."
// The kiosk day pickers (Setup/Cleanup Teams, Floaters, Class Check-In,
// Playground) list only the days with a schedule grid in the kiosk's own
// semester (utils/classSchedule.js's listKioskClassDays).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `kiosk-day-buttons-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `kiosk-day-buttons-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createSemester, listKioskClassDays } = require('../utils/classSchedule');
const { setActiveKioskSemesterId } = require('../utils/kioskSettings');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function addGrid(semesterId, day) {
  await db.prepare('INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES (?, ?, ?)').run(`${day} grid`, day, semesterId);
}

let cookie;
async function get(url) {
  if (!cookie) {
    const res = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
    cookie = res.headers['set-cookie'];
  }
  return request(app).get(url).set('Cookie', cookie);
}

function dayLabels(html) {
  return Array.from(html.matchAll(/<span class="landing-label">([^<]+)<\/span>/g)).map((m) => m[1]);
}

test('kiosk day buttons follow the kiosk semester', async () => {
  // Start clean: no grids from the app's own first-boot seeding.
  await db.prepare('DELETE FROM class_schedules').run();
  const fall = await createSemester('Fall Kiosk Test');
  const spring = await createSemester('Spring Kiosk Test');
  await addGrid(fall.id, 'tuesday');
  await addGrid(fall.id, 'thursday');
  await addGrid(spring.id, 'monday');

  await setActiveKioskSemesterId(fall.id);
  assert.deepEqual(await listKioskClassDays(), ['tuesday', 'thursday']);

  for (const url of ['/setup?kiosk=1', '/volunteers?kiosk=1']) {
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.deepEqual(dayLabels(res.text), ['Tuesday', 'Thursday'], `${url} shows only the kiosk semester's days, no Monday`);
  }

  await setActiveKioskSemesterId(spring.id);
  assert.deepEqual(await listKioskClassDays(), ['monday']);
  assert.deepEqual(dayLabels((await get('/setup?kiosk=1')).text), ['Monday']);
});

test('a kiosk semester with no days yet says so instead of showing buttons', async () => {
  const empty = await createSemester('Empty Kiosk Test');
  await setActiveKioskSemesterId(empty.id);
  assert.deepEqual(await listKioskClassDays(), []);
  const res = await get('/volunteers?kiosk=1');
  assert.equal(res.status, 200);
  assert.deepEqual(dayLabels(res.text), []);
  assert.match(res.text, /No class days are set up for the kiosk's semester yet/);
});
