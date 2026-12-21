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

// A real request: "Co-op admin portal member count on homepage should only
// count members registration for the semester settings at default".
test('Co-op Admin homepage member counts only count members registered in the default semester (admin-type parents count as parents)', async () => {
  const { createClass, setEnrollment } = require('../utils/classSchedule');
  const { lastInsertRowid: fallId } = await db.prepare("INSERT INTO semesters (title) VALUES ('Count Fall')").run();
  const { lastInsertRowid: winterId } = await db.prepare("INSERT INTO semesters (title) VALUES ('Count Winter')").run();
  await createClassSchedule({ title: 'Count Fall - Monday', dayOfWeek: 'monday', semesterId: fallId });
  await createClassSchedule({ title: 'Count Winter - Monday', dayOfWeek: 'monday', semesterId: winterId });

  const family = async (name, parentType) => {
    const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(name)).id;
    await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, ?, ?, 1)").run(`${name} Parent`, `${name}-p`, parentType, familyId);
    return (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, 'student', ?, 1) RETURNING id").get(`${name} Kid`, `${name}-k`, familyId)).id;
  };
  const fallKid1 = await family('FallOne', 'parent');
  const fallKid2 = await family('FallTwo', 'admin');
  const winterKid = await family('WinterOnly', 'parent');

  const fallClass = await createClass({ day: 'monday', hourPosition: 1, className: 'Fall Count Class', semesterId: fallId });
  const winterClass = await createClass({ day: 'monday', hourPosition: 2, className: 'Winter Count Class', semesterId: winterId });
  await setEnrollment(fallClass, [fallKid1, fallKid2]);
  await setEnrollment(winterClass, [winterKid]);

  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const counts = async () => {
    const html = (await request(app).get('/admin').set('Cookie', login.headers['set-cookie'])).text;
    const card = html.slice(html.indexOf('<h2>Monday Members</h2>'));
    const value = (label) => parseInt(new RegExp(`<span class="mah-member-value">(\\d+)</span>\\s*<span class="mah-member-label">${label}</span>`).exec(card)[1], 10);
    return { families: value('Families'), parents: value('Parents'), students: value('Students') };
  };

  await setActiveKioskSemesterId(fallId);
  assert.deepEqual(await counts(), { families: 2, parents: 2, students: 2 }, 'Fall only, with the admin-type parent counted');
  await setActiveKioskSemesterId(winterId);
  assert.deepEqual(await counts(), { families: 1, parents: 1, students: 1 }, 'Winter only');

  // A real bug report: "I deleted the student registrations for Spring
  // semester and its still showing 2 registered students on the member
  // count." Cancelled registrations (a member cancelling from their
  // portal, or an admin removing a row straight from the database) no
  // longer count.
  const { unregisterFromClass } = require('../utils/classRegistration');
  await setActiveKioskSemesterId(fallId);
  const unreg = await unregisterFromClass({ classId: fallClass, studentId: fallKid1, accountId: null });
  assert.equal(unreg.ok, true);
  assert.deepEqual(await counts(), { families: 1, parents: 1, students: 1 }, 'a member cancelling drops them from the counts');
  await db.prepare('DELETE FROM class_enrollments WHERE class_id = ?').run(fallClass);
  assert.deepEqual(await counts(), { families: 0, parents: 0, students: 0 }, 'deleted signups never linger on the counts');
});
