// A real request: "Teacher portal Class attendance, dates will match what
// is on the attendance for that day of co-op, whatever day that class is
// assigned to" and "Teacher portal, attendance, view lesson plan or view
// sub plan. Be able to click on each assignment and read them, or click
// on the videos, view the quiz etc."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `teacher-attendance-dates-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `teacher-attendance-dates-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
const { createClass, ensureDayRoster, ensureClassRoster, syncClassRosterMembers } = require('../utils/classSchedule');
const { createAssignment, createContentItem } = require('../utils/academics');
const { adminAddStudentToClass } = require('../utils/classRegistration');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginTeacher(classId) {
  const code = await generateMemberCode();
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Dates Teacher', ?, ?, 'parent', 1) RETURNING id").get(code, code)).id;
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(classId, memberId);
  const accountId = (
    await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'dates-teacher@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))
  ).id;
  const teacherRole = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, teacherRole.id);
  const res = await request(app).post('/login').type('form').send({ email: 'dates-teacher@example.com', password: 'testpassword123', next: '/teacher' });
  return res.headers['set-cookie'];
}

test("a class's teacher attendance shows every co-op date of its own day, and the lesson plan's items are links", async () => {
  const classId = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Dates Class', room: 'Room 4' });
  const cls = await db.prepare('SELECT semester_id FROM classes WHERE id = ?').get(classId);
  const studentRosterId = await ensureDayRoster('wednesday', 'student', cls.semester_id);
  for (const d of ['2026-09-02', '2026-09-09']) {
    await db.prepare('INSERT INTO roster_dates (roster_id, session_date) VALUES (?, ?) ON CONFLICT (roster_id, session_date) DO NOTHING').run(studentRosterId, d);
  }
  await ensureClassRoster(classId);
  const kidCode = await generateMemberCode();
  const kidId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Dates Kid', ?, ?, 'student', 1) RETURNING id").get(kidCode, kidCode)).id;
  const cookie = await loginTeacher(classId);
  const adminAccount = (await db.prepare('SELECT id FROM member_accounts ORDER BY id LIMIT 1').get()).id;
  await adminAddStudentToClass(classId, kidId, adminAccount);
  await syncClassRosterMembers(classId);

  // Visiting the class page sets up its roster; then the attendance page.
  await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  const page = await request(app).get(`/teacher/classes/${classId}/attendance`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /data-date="2026-09-02"/);
  assert.match(page.text, /data-date="2026-09-09"/);

  const assignmentId = await createAssignment({ classId, className: 'Dates Class', title: 'Week One', createdByAccountId: null });
  const readingId = await createContentItem({ assignmentId, type: 'text', title: 'Reading', body: 'Read me.' });
  const quizId = await createContentItem({ assignmentId, type: 'quiz', title: 'Week Quiz' });
  const plan = await request(app).get(`/teacher/classes/${classId}/view-lesson-plan`).set('Cookie', cookie);
  assert.match(plan.text, new RegExp(`href="/teacher/content/${readingId}\\?from=plan">Reading</a>`));
  assert.match(plan.text, new RegExp(`href="/teacher/content/${quizId}/questions">Week Quiz</a>`));
  const item = await request(app).get(`/teacher/content/${readingId}?from=plan`).set('Cookie', cookie);
  assert.equal(item.status, 200);
  assert.match(item.text, /Read me\./);
  assert.match(item.text, new RegExp(`href="/teacher/classes/${classId}/view-lesson-plan">&larr; Dates Class Lesson Plan`));
});
