// A real request: "Class registration logs, for students and teachers. If
// there are two entries for a class, registered and withdraw they should
// be on the same row."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `class-log-combined-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `class-log-combined-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { combineClassLogRows } = require('../utils/classRegistration');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('a sign-up and a withdrawal for the same class share one row, dates listed oldest first', () => {
  const staff = combineClassLogRows([
    { studentId: 1, classId: 9, role: 'teacher', action: 'withdrew', createdAt: '2027-01-05 10:00:00', registeredOnLabel: '1-5-2027', registeredAtLabel: '10:00am', status: 'staff-withdrew' },
    { studentId: 1, classId: 9, role: 'teacher', action: 'signed_up', createdAt: '2027-01-02 09:00:00', registeredOnLabel: '1-2-2027', registeredAtLabel: '9:00am', status: 'staff-teacher' },
    { studentId: 1, classId: 9, role: 'assistant', action: 'signed_up', createdAt: '2027-01-01 09:00:00', registeredOnLabel: '1-1-2027', registeredAtLabel: '9:00am', status: 'staff-assistant' },
  ]);
  assert.equal(staff.length, 2);
  assert.equal(staff[0].status, 'staff-withdrew', 'the newest entry sets the status');
  assert.deepEqual(staff[0].events.map((e) => e.label), ['Signed up', 'Withdrew']);
  const students = combineClassLogRows([
    { studentId: 2, classId: 9, status: 'cancelled', createdAt: '2027-01-02 09:00:00', cancelledAt: '2027-01-04 09:00:00', registeredOnLabel: '1-2-2027', registeredAtLabel: '9:00am', cancelledOnLabel: '1-4-2027', cancelledAtLabel: '9:00am' },
  ]);
  assert.deepEqual(students[0].events.map((e) => `${e.label} ${e.onLabel}`), ['Registered 1-2-2027', 'Withdrew 1-4-2027']);
});

test('the Teacher/Assistant Registration Log shows a signup and a withdrawal on one row', async () => {
  const classId = (await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, 'Pottery') RETURNING id").get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Tess Teacher', 'tess-1', 'parent', 1) RETURNING id").get()).id;
  const { logStaffSignup } = require('../utils/classStaffLog');
  await logStaffSignup(classId, memberId, 'teacher', 'signed_up');
  await db.prepare("UPDATE class_staff_signup_log SET created_at = '2026-01-02 15:00:00'").run();
  await logStaffSignup(classId, memberId, 'teacher', 'withdrew');
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/admin' });
  const page = await request(app).get('/admin/schedule?tab=staffregistrationlog').set('Cookie', login.headers['set-cookie']);
  assert.equal(page.status, 200);
  const rows = page.text.match(/<td data-label="Name" class="crl-student"><span class="crl-name">Tess Teacher<\/span>/g) || [];
  assert.equal(rows.length, 1);

  assert.match(page.text, /<ul class="crl-events"><li class=""><span class="crl-event-label">Signed up<\/span>[\s\S]*?<li class="is-withdrew"><span class="crl-event-label">Withdrew<\/span>/);
});
