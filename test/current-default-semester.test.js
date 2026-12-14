// A real request: "In semester settings. When you click on each semester
// there is a setting to make it the current default semester. This means
// name tags will only show schedules for that semester."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `current-default-semester-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { liveMemberScheduleRowsForDay } = require('../utils/classSchedule');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');

test.before(() => app.ready);
test.after(() => {
  for (const f of [testDbPath, `${testDbPath}-wal`, `${testDbPath}-shm`]) fs.rmSync(f, { force: true, recursive: true });
});

async function loginAsMainAdmin() {
  const res = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = res.headers['set-cookie'];
  const page = await request(app).get('/admin/settings?tab=semesters').set('Cookie', cookie);
  return { cookie, page, csrfToken: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

test('each semester can be made the current default, and schedules then only use its classes', async () => {
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall Default Test') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring Default Test') RETURNING id").get()).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Semester Kid', 'semester-kid', 'student') RETURNING id").get()).id;
  for (const [sem, name, pos] of [[fall, 'Fall Art', 1], [spring, 'Spring Robotics', 2]]) {
    const cls = (await db.prepare("INSERT INTO classes (day, class_name, hour_position, semester_id) VALUES ('monday', ?, ?, ?) RETURNING id").get(name, pos, sem)).id;
    await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, kid);
  }

  const admin = await loginAsMainAdmin();
  assert.match(admin.page.text, /name="makeCurrent" value="1"/);
  const res = await request(app)
    .post(`/admin/schedule/semesters/${spring}/update`)
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ title: 'Spring Default Test', makeCurrent: '1', back: '/admin/settings?tab=semesters', _csrf: admin.csrfToken });
  assert.equal(res.status, 302);
  assert.equal(await getActiveKioskSemesterId(), spring);

  const page = await request(app).get('/admin/settings?tab=semesters').set('Cookie', admin.cookie);
  assert.match(page.text, /Spring Default Test<\/button>\s*<span class="badge-pill badge-pill-green"[^>]*>Current</);

  const names = Object.values((await liveMemberScheduleRowsForDay('monday'))[kid] || {}).map((r) => r.class_name);
  assert.deepEqual(names, ['Spring Robotics']);
});

// A real request: "Co-op member page needs a semester drop down to view the
// different semesters of members. Add a quick view grid layout card of all
// of the members registered that semester in 3 columns in alphabetical
// order according to last name."
test('Co-op Members: semester dropdown (current by default) and a last-name quick view of who is registered', async () => {
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall Members Test') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring Members Test') RETURNING id").get()).id;
  const add = async (family, kid, parent, sem) => {
    const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(family)).id;
    const k = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES (?, ?, 'student', ?) RETURNING id").get(kid, kid, fam)).id;
    await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES (?, ?, 'parent', ?)").run(parent, parent, fam);
    const cls = (await db.prepare("INSERT INTO classes (day, class_name, hour_position, semester_id) VALUES ('monday', ?, 3, ?) RETURNING id").get(`${family} class`, sem)).id;
    await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, k);
  };
  await add('Zeller', 'Amy Zeller', 'Dan Zeller', spring);
  await add('Brown', 'Cal Brown', 'Eve Brown', spring);
  await add('Fallon', 'Gus Fallon', 'Hal Fallon', fall);
  await require('../utils/kioskSettings').setActiveKioskSemesterId(spring);

  const admin = await loginAsMainAdmin();
  const page = (await request(app).get('/admin/members').set('Cookie', admin.cookie)).text;
  assert.match(page, new RegExp(`<option value="${spring}" selected>Spring Members Test</option>`));
  const grid = page.slice(page.indexOf('class="members-quick-grid"'), page.indexOf('</ol>', page.indexOf('class="members-quick-grid"')));
  const names = [...grid.matchAll(/members-quick-name">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(names, ['Cal Brown', 'Eve Brown', 'Amy Zeller', 'Dan Zeller']);
  assert.doesNotMatch(page, /Gus Fallon/, 'no bleed-through from another semester');

  const fallPage = (await request(app).get(`/admin/members?semesterId=${fall}`).set('Cookie', admin.cookie)).text;
  assert.match(fallPage, /Gus Fallon/);
  assert.doesNotMatch(fallPage, /Amy Zeller/);
  const all = (await request(app).get('/admin/members?semesterId=all').set('Cookie', admin.cookie)).text;
  assert.match(all, /Gus Fallon/);
  assert.match(all, /Amy Zeller/);
});
