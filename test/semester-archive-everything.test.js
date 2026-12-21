// A real request: "If i click archive semester it will archive the floater
// assignments, setup/cleanup assignments, attendance records, class
// attendance, playground attendance, schedule grid, everything about that
// semester goes to archive. That semester will also no longer appear in
// the dropdown choices for view on all the different pages. Archiving a
// semester will also archive all teacher views and classes for that
// semester." (Classes, rosters, registrations and teacher views are
// covered by test/semester-archive.test.js.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `semester-archive-everything-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `semester-archive-everything-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { getActiveKioskSemesterId, setActiveKioskSemesterId } = require('../utils/kioskSettings');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('archiving the current default semester: it leaves every view dropdown, old links fall back, and the default moves on', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const admin = login.headers['set-cookie'];
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring Keep 2027') RETURNING id").get()).id;
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall Gone 2026') RETURNING id").get()).id;
  for (const sem of [spring, fall]) {
    await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Monday', 'monday', ?)").run(sem);
  }
  await setActiveKioskSemesterId(fall);

  const settings = await request(app).get('/admin/settings?tab=semesters').set('Cookie', admin);
  assert.match(settings.text, /Its schedule grids, floater assignments, setup\/cleanup, attendance, playground attendance and teacher views go to the archive too, and it leaves every semester dropdown\./);
  const res = await request(app).post(`/admin/schedule/semesters/${fall}/archive`).set('Cookie', admin).type('form').send({ back: '/admin/settings?tab=semesters', _csrf: csrfOf(settings.text) });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /"Spring Keep 2027" is now the current default semester\./);

  // The default (kiosk, name tags, every page that opens on "current")
  // moved to the newest semester still active.
  assert.equal(await getActiveKioskSemesterId(), spring);

  // Floaters, Setup/Cleanup, Attendance, Classes, Orientation: the archived
  // semester isn't a choice in any view dropdown.
  for (const url of ['/admin/volunteers/monday/manage', '/admin/setup/monday/manage', '/admin/rosters', '/admin/schedule?tab=monday', '/admin/orientation']) {
    const page = await request(app).get(url).set('Cookie', admin);
    assert.equal(page.status, 200, url);
    assert.doesNotMatch(page.text, /Fall Gone 2026/, `${url} must not offer the archived semester`);
  }

  // An old link to the archived semester opens the page on the default
  // semester instead...
  const old = await request(app).get(`/admin/volunteers/monday/manage?semesterId=${fall}&x=1`).set('Cookie', admin);
  assert.equal(old.status, 302);
  assert.equal(old.headers.location, '/admin/volunteers/monday/manage?x=1');
  const setupOld = await request(app).get(`/admin/setup/monday/manage?semesterId=${fall}`).set('Cookie', admin);
  assert.equal(setupOld.headers.location, '/admin/setup/monday/manage');
  // ...an active semester's link is left alone, and the archived
  // semester's own read-only view still opens.
  const live = await request(app).get(`/admin/volunteers/monday/manage?semesterId=${spring}`).set('Cookie', admin);
  assert.equal(live.status, 200);
  const view = await request(app).get(`/admin/schedule/semesters/${fall}/archive`).set('Cookie', admin);
  assert.equal(view.status, 200);
  const roster = await request(app).get(`/admin/rosters?tab=monday-student&semesterId=${fall}&archived=1`).set('Cookie', admin);
  assert.equal(roster.status, 200, "the archive view's own day roster links still open");
});
