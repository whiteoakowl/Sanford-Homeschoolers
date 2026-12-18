// A real request: "Spring Monday co-op was removed from semester settings.
// All of the classes for that were on Monday, where did they go? They
// should have been automatically deleted. They are still appearing as
// classes for teachers and assistants on the logs and such."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `removed-semester-day-classes-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `removed-semester-day-classes-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, cleanupClassesOfRemovedSemesterDays } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];
const classId = async (name) => (await db.prepare('SELECT id FROM classes WHERE class_name = ?').get(name))?.id;

async function login() {
  const res = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = res.headers['set-cookie'];
  const page = await request(app).get('/admin/schedule?tab=settings').set('Cookie', cookie);
  return { cookie, csrf: csrfOf(page.text) };
}

test('unchecking a day on a semester deletes that semester\'s classes on that day', async () => {
  const { cookie, csrf } = await login();
  await request(app).post('/admin/schedule/semesters').set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Spring Drop', days: ['monday', 'wednesday'] });
  const spring = await db.prepare("SELECT id FROM semesters WHERE title = 'Spring Drop'").get();

  await createClass({ day: 'monday', hourPosition: 1, className: 'Drop Monday Art', room: 'House 1', semesterId: spring.id });
  await createClass({ day: 'wednesday', hourPosition: 1, className: 'Keep Wednesday Art', room: 'House 1', semesterId: spring.id });
  await createClass({ day: 'monday', hourPosition: 2, className: 'Unlabeled Monday', room: 'House 2', semesterId: null });
  const mondayId = await classId('Drop Monday Art');
  const admin = await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Tia Teacher', 'TT1', 'parent', 1) RETURNING id").get();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(mondayId, admin.id);
  await db.prepare("INSERT INTO class_staff_signup_log (class_id, member_id, role, action) VALUES (?, ?, 'teacher', 'signed_up')").run(mondayId, admin.id);

  // The settings page warns with a per-day class count before saving.
  const settings = await request(app).get('/admin/settings?tab=semesters').set('Cookie', cookie);
  assert.equal(settings.status, 200);
  assert.match(settings.text, /data-class-count="1"/);
  assert.match(settings.text, /data-semester-edit-form/);

  const res = await request(app).post(`/admin/schedule/semesters/${spring.id}/update`).set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Spring Drop', days: ['wednesday'] });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /Removed 1 class on the unchecked day/);

  assert.equal(await classId('Drop Monday Art'), undefined);
  assert.ok(await classId('Keep Wednesday Art'));
  assert.ok(await classId('Unlabeled Monday'));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM class_staff WHERE class_id = ?').get(mondayId)).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM class_staff_signup_log WHERE class_id = ?').get(mondayId)).n, 0);
});

test('the one-time boot cleanup removes classes left on a day already removed', async () => {
  await db.prepare("DELETE FROM app_settings WHERE key = 'cleanup_removed_semester_day_classes_v1'").run();
  const { cookie, csrf } = await login();
  await request(app).post('/admin/schedule/semesters').set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Old Spring', days: ['monday', 'thursday'] });
  const old = await db.prepare("SELECT id FROM semesters WHERE title = 'Old Spring'").get();
  await createClass({ day: 'monday', hourPosition: 1, className: 'Orphan Monday', room: 'House 3', semesterId: old.id });
  await createClass({ day: 'thursday', hourPosition: 1, className: 'Kept Thursday', room: 'House 3', semesterId: old.id });
  // How the live data got here: the old update route dropped only the day.
  await db.prepare("DELETE FROM class_schedules WHERE semester_id = ? AND day_of_week = 'monday'").run(old.id);

  // A semester with no day settings at all is left alone.
  await db.prepare("INSERT INTO semesters (title) VALUES ('No Days Semester')").run();
  const noDays = await db.prepare("SELECT id FROM semesters WHERE title = 'No Days Semester'").get();
  await db.prepare('DELETE FROM class_schedules WHERE semester_id = ?').run(noDays.id);
  await createClass({ day: 'friday', hourPosition: 1, className: 'No Days Friday', room: 'House 4', semesterId: noDays.id });

  assert.equal(await cleanupClassesOfRemovedSemesterDays(), 1);
  assert.equal(await classId('Orphan Monday'), undefined);
  assert.ok(await classId('Kept Thursday'));
  assert.ok(await classId('No Days Friday'));
  assert.equal(await cleanupClassesOfRemovedSemesterDays(), 0);
});
