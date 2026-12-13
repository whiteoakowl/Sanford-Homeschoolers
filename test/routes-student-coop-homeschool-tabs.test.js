// Coverage for a real request: "Student portal, we need to separate
// homeschool family management from co-op class information. There
// should be two tabs one labeled co-op classes. The other labeled
// homeschool classes. Student co-op information will be the first
// subpage. The co-op class schedule tab will move to the 2nd subpage
// under co-op classes. Classroom dashboard. Co-op attendance, co-op
// grades. Family Homeschool tab will have homeschool classes, homeschool
// attendance, homeschool grades, weekly planner, volunteer hours,
// portfolio, transcripts."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `student-coop-homeschool-tabs-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `student-coop-homeschool-tabs-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

let counter = 0;
async function createStudent() {
  counter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Tabs Family ${counter}`)).id;
  const code = `tabs-student-${counter}`;
  const studentId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, birthday, active) VALUES (?, ?, ?, 'student', ?, '5th Grade', '2015-03-04', 1) RETURNING id")
      .get(`Tabs Student ${counter}`, code, code, familyId)
  ).id;
  const email = `${code}@example.com`;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(studentId, email, hashPassword('testpassword123'))
  ).id;
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'student'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  const login = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/student' });
  return { studentId, cookie: login.headers['set-cookie'] };
}

test('Student nav has Co-op Classes and Homeschool Classes tabs with the requested subpages in order', async () => {
  const { cookie } = await createStudent();
  const res = await request(app).get('/student/co-op').set('Cookie', cookie);
  assert.equal(res.status, 200);
  const html = res.text;
  assert.match(html, />\s*Co-op Classes\s*</);
  assert.match(html, />\s*Homeschool Classes\s*</);
  assert.doesNotMatch(html, /Co-op Schedule</);
  // Each subpage link appears after the one before it (some also appear
  // elsewhere, e.g. the mobile tab bar, so search forward from the last).
  const order = (labels) => {
    let at = 0;
    return labels.map((l) => {
      at = html.indexOf(l, at);
      return at;
    });
  };
  const coop = order(['/student/co-op"', '/student/classes"', '/student/classes/dashboard"', '/student/co-op/attendance"', '/student/co-op/grades"']);
  coop.forEach((i) => assert.ok(i > 0));
  assert.deepEqual([...coop].sort((a, b) => a - b), coop);
  const home = order([
    '/student/family-school"',
    '/student/family-school/weekly-planner"',
    '/student/family-school/attendance"',
    '/student/family-school/grades"',
    '/student/family-school/volunteer-hours"',
    '/student/family-school/portfolio"',
    '/student/transcript"',
  ]);
  home.forEach((i) => assert.ok(i > 0));
  assert.deepEqual([...home].sort((a, b) => a - b), home);
});

// A real request: "Student portal, co-op information page should say
// Student co-op information. Instead of having the classes listed on that
// page it should list the student rules and policies."
test('Student Co-op Information shows the student\'s own facts and the Student Rules & Policies, not a class list', async () => {
  const { cookie } = await createStudent();
  const empty = await request(app).get('/student/co-op').set('Cookie', cookie);
  assert.equal(empty.status, 200);
  assert.match(empty.text, /<h1>Student Co-op Information<\/h1>/);
  assert.match(empty.text, /5th Grade/);
  assert.doesNotMatch(empty.text, /My Co-op Classes/);
  assert.match(empty.text, /Student Rules &amp; Policies/);
  assert.match(empty.text, /haven't been posted yet/);
  assert.match(empty.text, />Student Co-op Information</, 'the subpage link is renamed too');

  await require('../utils/classProcedures').studentRules.saveHtml('<p>Walk in the halls.</p><script>alert(1)</script>');
  const res = await request(app).get('/student/co-op').set('Cookie', cookie);
  assert.match(res.text, /<p>Walk in the halls\.<\/p>/);
  assert.doesNotMatch(res.text, /alert\(1\)/);
  const noFile = await request(app).get('/student/co-op/rules/file').set('Cookie', cookie);
  assert.equal(noFile.status, 404);
  const print = await request(app).get('/student/co-op/rules/print').set('Cookie', cookie);
  assert.equal(print.status, 302);
});

test('a Co-op Admin writes Student Rules & Policies and uploads a document under Settings', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  const adminCookie = login.headers['set-cookie'];
  const menu = await request(app).get('/admin/settings').set('Cookie', adminCookie);
  assert.match(menu.text, /href="\/admin\/settings\?tab=studentrules"/);
  const tab = await request(app).get('/admin/settings?tab=studentrules').set('Cookie', adminCookie);
  assert.equal(tab.status, 200);
  assert.match(tab.text, /name="studentRulesHtml"/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(tab.text)[1];
  const save = await request(app).post('/admin/settings/student-rules').set('Cookie', adminCookie).type('form').send({ _csrf: csrf, studentRulesHtml: '<p>Be kind.</p>' });
  assert.equal(save.status, 302);
  assert.equal(await require('../utils/classProcedures').studentRules.getHtml(), '<p>Be kind.</p>');
  const up = await request(app)
    .post(`/admin/settings/student-rules/file?_csrf=${encodeURIComponent(csrf)}`)
    .set('Cookie', adminCookie)
    .attach('file', Buffer.from('%PDF-1.4 fake'), { filename: 'rules.pdf', contentType: 'application/pdf' });
  assert.equal(up.status, 302);
  assert.match(decodeURIComponent(up.headers.location), /uploaded/);

  const { cookie } = await createStudent();
  const page = await request(app).get('/student/co-op').set('Cookie', cookie);
  assert.match(page.text, /\/student\/co-op\/rules\/file\?download=1/);
  assert.match(page.text, /\/student\/co-op\/rules\/print/);
  const file = await request(app).get('/student/co-op/rules/file').set('Cookie', cookie);
  assert.equal(file.status, 200);
  const del = await request(app).post('/admin/settings/student-rules/file/delete').set('Cookie', adminCookie).type('form').send({ _csrf: csrf });
  assert.equal(del.status, 302);
  assert.equal(await require('../utils/classProcedures').studentRules.getFile(), null);
});

test('Co-op Attendance and Co-op Grades pages load; old ?view=coop link redirects', async () => {
  const { cookie } = await createStudent();
  const att = await request(app).get('/student/co-op/attendance').set('Cookie', cookie);
  assert.equal(att.status, 200);
  assert.match(att.text, /<h1>Co-op Attendance/);
  assert.doesNotMatch(att.text, /student-attendance-view-select/);
  const grades = await request(app).get('/student/co-op/grades').set('Cookie', cookie);
  assert.equal(grades.status, 200);
  assert.match(grades.text, /<h1>Co-op Grades<\/h1>/);
  const old = await request(app).get('/student/family-school/attendance?view=coop').set('Cookie', cookie);
  assert.equal(old.status, 302);
  assert.equal(old.headers.location, '/student/co-op/attendance');
  const homeAtt = await request(app).get('/student/family-school/attendance').set('Cookie', cookie);
  assert.equal(homeAtt.status, 200);
  assert.match(homeAtt.text, /<h1>Homeschool Attendance/);
});

test('Classroom Dashboard is co-op only; homeschool classes have their own page', async () => {
  const { cookie } = await createStudent();
  const dash = await request(app).get('/student/classes/dashboard').set('Cookie', cookie);
  assert.equal(dash.status, 200);
  assert.doesNotMatch(dash.text, /type=family/);
  const old = await request(app).get('/student/classes/dashboard?type=family').set('Cookie', cookie);
  assert.equal(old.status, 302);
  assert.equal(old.headers.location, '/student/family-school');
  const hs = await request(app).get('/student/family-school').set('Cookie', cookie);
  assert.equal(hs.status, 200);
  assert.match(hs.text, /<h1>Homeschool Classes<\/h1>/);
});

test('Volunteer Hours lists only this student\'s own hours, read-only', async () => {
  const me = await createStudent();
  const other = await createStudent();
  await db.prepare('INSERT INTO family_school_volunteer_hours (student_id, hour_date, hours, activity_description) VALUES (?, ?, ?, ?)').run(me.studentId, '2026-10-02', 2.5, 'Food bank sorting');
  await db.prepare('INSERT INTO family_school_volunteer_hours (student_id, hour_date, hours, activity_description) VALUES (?, ?, ?, ?)').run(other.studentId, '2026-10-03', 4, 'Someone else entry');
  const res = await request(app).get('/student/family-school/volunteer-hours').set('Cookie', me.cookie);
  assert.equal(res.status, 200);
  assert.match(res.text, /Food bank sorting/);
  assert.match(res.text, /2\.5 hours/);
  assert.doesNotMatch(res.text, /Someone else entry/);
  assert.doesNotMatch(res.text, /<form[^>]*method="post"[^>]*volunteer/i);
});

test('Volunteer Hours needs its own permission', async () => {
  const { cookie } = await createStudent();
  const perm = await db.prepare("SELECT id FROM permissions WHERE key = 'view_student_volunteer_hours'").get();
  assert.ok(perm);
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'student'").get();
  const granted = await db.prepare('SELECT 1 AS ok FROM role_permissions WHERE role_id = ? AND permission_id = ?').get(role.id, perm.id);
  assert.ok(granted, 'students get Volunteer Hours by default');
  await db.prepare('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?').run(role.id, perm.id);
  try {
    const res = await request(app).get('/student/family-school/volunteer-hours').set('Cookie', cookie);
    assert.notEqual(res.status, 200);
  } finally {
    await db.prepare('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)').run(role.id, perm.id);
  }
});

// Later real requests: "It doesn't need to show the family sections on
// that page" and "the student portal co-op class page and homeschool
// class page should look like the classroom dashboard page on parent
// portal".
test('Classroom Dashboard and Homeschool Classes use Parent Portal\'s clickable class cards; no family sections', async () => {
  const { studentId, cookie } = await createStudent();
  const { family_id: familyId } = await db.prepare('SELECT family_id FROM members WHERE id = ?').get(studentId);
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES ('Sec Parent', 'sec-p', 'sec-p', 'parent', ?, 1) RETURNING id").get(familyId)).id;
  const sectionId = (await db.prepare("INSERT INTO sections (name) VALUES ('Blue Section') RETURNING id").get()).id;
  await db.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?)').run(parentId, sectionId);
  const { createClass, setEnrollment } = require('../utils/classSchedule');
  const classId = await createClass({ day: 'monday', hourPosition: 1, className: 'Card Class', room: 'Room 9' });
  await setEnrollment(classId, [studentId]);
  const fcId = (await db.prepare("INSERT INTO family_school_classes (family_id, class_name) VALUES (?, 'Home Math') RETURNING id").get(familyId)).id;
  await db.prepare('INSERT INTO family_school_class_students (class_id, student_id) VALUES (?, ?)').run(fcId, studentId);

  const info = await request(app).get('/student/co-op').set('Cookie', cookie);
  assert.equal(info.status, 200);
  assert.doesNotMatch(info.text, /Blue Section/);
  assert.doesNotMatch(info.text, /Family Section/);
  for (const page of [await request(app).get('/student/classes/dashboard').set('Cookie', cookie)]) {
    assert.match(page.text, />Monday</);
    assert.match(page.text, /class-dash-grid parent-class-dash-grid/);
    assert.match(page.text, new RegExp(`<a class="class-dash-card-link" href="/student/classes/dashboard/${classId}">[\\s\\S]*?Card Class[\\s\\S]*?Teacher: `));
    assert.doesNotMatch(page.text, />View Class</);
  }
  const hs = await request(app).get('/student/family-school').set('Cookie', cookie);
  assert.match(hs.text, new RegExp(`<a class="class-dash-card-link" href="/student/family-school/classes/${fcId}">[\\s\\S]*?Home Math`));
  assert.doesNotMatch(hs.text, />View Class</);
});
