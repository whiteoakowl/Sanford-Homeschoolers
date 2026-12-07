// A real request: a class's own page should show who is on its wait list
// and in what order - "Add a Wait List section to each class's Staff &
// Roster tab showing everyone in order, with buttons to move someone into
// the class or remove them."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `class-waitlist-admin-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `class-waitlist-admin-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass } = require('../utils/classSchedule');
const { adminAddStudentToClass } = require('../utils/classRegistration');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Staff & Roster shows the wait list in order, and an admin can move someone in or remove them', async () => {
  const classId = await createClass({ day: 'monday', hourPosition: 1, className: 'Tiny Pottery', capacity: 1 });
  const kid = async (name) => (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES (?, ?, 'student', 1) RETURNING id").get(name, name)).id;
  const first = await kid('Ava First');
  const second = await kid('Ben Second');
  const third = await kid('Cal Third');
  const adminAccount = (await db.prepare('SELECT id FROM member_accounts ORDER BY id LIMIT 1').get()).id;
  for (const id of [first, second, third]) await adminAddStudentToClass(classId, id, adminAccount);

  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const url = `/admin/class-schedule/classes/${classId}/manage?tab=staffRoster`;
  let page = await request(app).get(url).set('Cookie', cookie);
  assert.match(page.text, /<h2>Wait List \(2\)<\/h2>/);
  assert.match(page.text, /<td>1<\/td>\s*<td>Ben Second[^]*?<td>2<\/td>\s*<td>Cal Third/, 'in order');
  const regId = async (studentId) => (await db.prepare("SELECT id FROM class_registrations WHERE class_id = ? AND student_id = ? AND status = 'waitlisted'").get(classId, studentId)).id;
  const csrf = csrfOf(page.text);

  // Move #2 in, even though the class is full.
  const calReg = await regId(third);
  let res = await request(app).post(`/admin/class-schedule/classes/${classId}/waitlist/${calReg}/promote`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(res.headers.location), /Moved Cal Third from the wait list into the class/);
  assert.ok(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(classId, third), 'enrolled');
  assert.equal((await db.prepare('SELECT status FROM class_registrations WHERE id = ?').get(calReg)).status, 'confirmed');
  assert.equal((await db.prepare('SELECT waitlist_position FROM class_registrations WHERE id = ?').get(await regId(second))).waitlist_position, 1);

  // Remove the last one waiting.
  const benReg = await regId(second);
  res = await request(app).post(`/admin/class-schedule/classes/${classId}/waitlist/${benReg}/remove`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(res.headers.location), /Removed Ben Second from the wait list/);
  assert.equal((await db.prepare('SELECT status FROM class_registrations WHERE id = ?').get(benReg)).status, 'cancelled');
  assert.equal(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(classId, second), undefined);

  page = await request(app).get(url).set('Cookie', cookie);
  assert.match(page.text, /<h2>Wait List \(0\)<\/h2>/);
  assert.match(page.text, /Nobody is on the wait list/);
});
