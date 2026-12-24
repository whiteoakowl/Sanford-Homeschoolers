// A real request: "Registration log should show class time. All class
// registration logs." The student Class Registration Log (Classes tab and
// Logs tab, on screen, print and CSV) and the Teacher/Assistant
// Registration Log all show each class's time next to its day.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `reg-log-class-time-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `reg-log-class-time-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { classRegistrationLogRows, staffRegistrationLogRows, allClassRegistrationActions } = require('../utils/classRegistration');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

test('every class registration log shows the class time', async () => {
  const classId = (await db.prepare("INSERT INTO classes (class_name, day, hour_position, start_time, end_time) VALUES ('Timed Chemistry', 'monday', 1, '10:00', '10:55') RETURNING id").get()).id;
  const student = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Sam Student', 'rlct-s', 'student') RETURNING id").get()).id;
  const teacher = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Tess Teacher', 'rlct-t', 'parent') RETURNING id").get()).id;
  const account = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, 'rlct@test.local', 'x', 'active') RETURNING id").get(teacher)).id;
  await db.prepare("INSERT INTO class_registrations (class_id, student_id, registered_by_account_id, status) VALUES (?, ?, ?, 'confirmed')").run(classId, student, account);
  await db.prepare("INSERT INTO class_staff_signup_log (class_id, member_id, role, action) VALUES (?, ?, 'teacher', 'signed_up')").run(classId, teacher);

  // h:mmam/pm, the co-op's own time format.
  const time = /10:00am-10:55am/;
  const opts = { semesterId: null };
  assert.match((await classRegistrationLogRows({}, opts))[0].classTimeLabel, time);
  assert.match((await staffRegistrationLogRows({}, opts))[0].classTimeLabel, time);
  assert.match((await allClassRegistrationActions()).find((a) => a.className === 'Timed Chemistry').classTimeLabel, time);

  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  for (const url of [
    '/admin/schedule/classregistrationlog/export.csv',
    '/admin/schedule/classregistrationlog/print',
    '/admin/schedule/staffregistrationlog/export.csv',
  ]) {
    const res = await request(app).get(url).set('Cookie', cookie);
    assert.equal(res.status, 200, url);
    assert.match(res.text, /Class Time/, url);
    assert.match(res.text, time, url);
  }
});
