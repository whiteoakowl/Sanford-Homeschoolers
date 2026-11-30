// A real bug report: "Parent portal class registration page. It is still
// showing a pill toggle for Monday spring 2026 semester even though I
// delete[d Monday] under the semester settings." Day buttons only come
// from current (not archived) semesters' grids that members can see.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `day-pills-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const cs = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

// The day buttons became one Semester dropdown of each semester/day (a
// later real request) - same rule for which days it lists.
const pills = (html) => [...html.matchAll(/<option value="\/parent\/classes\?day=(\w+)&/g)].map((m) => m[1]);

test('a day removed from a semester, or only on an archived/hidden grid, is not a day button', async () => {
  const spring = await cs.createSemester('Spring 2026');
  const old = await cs.createSemester('Fall 2025');
  await cs.createClassSchedule({ title: 'Spring Mon', dayOfWeek: 'monday', semesterId: spring.id });
  await cs.createClassSchedule({ title: 'Spring Wed', dayOfWeek: 'wednesday', semesterId: spring.id });
  await cs.createClassSchedule({ title: 'Old Fri', dayOfWeek: 'friday', semesterId: old.id });
  await db.prepare('UPDATE semesters SET archived_at = now_text() WHERE id = ?').run(old.id);
  await cs.createClassSchedule({ title: 'Hidden Tue', dayOfWeek: 'tuesday', semesterId: spring.id, visibleToMembers: false });

  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Pills') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Pia Pills', 'PP7', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'pills@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'pills@example.com', password: 'testpassword123' });

  assert.deepEqual(pills((await agent.get('/parent/classes')).text), ['monday', 'wednesday'], 'no archived Friday, no hidden Tuesday');

  // Remove Monday from Spring 2026 (Semester settings > edit days).
  const monday = (await db.prepare("SELECT id FROM class_schedules WHERE semester_id = ? AND day_of_week = 'monday'").get(spring.id)).id;
  await cs.deleteClassSchedule(monday);
  assert.deepEqual(pills((await agent.get('/parent/classes')).text), ['wednesday']);
  assert.deepEqual(pills((await agent.get(`/parent/classes?semesterId=${spring.id}`)).text), ['wednesday']);
});

// A real request: the blue box "should specify that students can't
// register until that date. There is a 2nd registration schedule that is
// currently open for parents to register as teachers and assistants.
// There should be a separate notification box for that."
test('Class Registration shows a student-registration notice and a separate teacher/assistant sign-up notice', async () => {
  await db.prepare('DELETE FROM registration_windows').run();
  const later = '2099-12-15 14:00:00';
  const earlier = '2000-01-01 00:00:00';
  await db.prepare("INSERT INTO registration_windows (label, opens_at, open_for_parent_register_student) VALUES ('Students', ?, true)").run(later);
  await db.prepare("INSERT INTO registration_windows (label, opens_at, closes_at, open_for_parent_teacher, open_for_parent_assistant) VALUES ('Staff', ?, '2099-01-31 22:00:00', true, true)").run(earlier);
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Notice') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Nia Notice', 'NN1', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Ned Notice', 'NN2', 'student', ?, 1)").run(fam);
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'notice@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'notice@example.com', password: 'testpassword123' });
  const page = (await agent.get('/parent/classes')).text;
  assert.match(page, /<strong>Student registration<\/strong> isn't open yet - students can be registered starting <strong>12\/15\/2099/);
  assert.match(page, /<strong>Sign-up for teachers and assistants is open now<\/strong> until 1\/31\/2099|<strong>Sign-up for teachers and assistants is open now<\/strong> until 01\/31\/2099/);
});

// A real request: "When you register for a class it should still stay on
// that class view. And show the withdraw button now. Same thing with
// clicking withdraw next to your name on the class."
test('registering, or joining/leaving as teacher, comes back with that class popup open', async () => {
  await db.prepare('DELETE FROM registration_windows').run();
  const sem = await cs.createSemester('Stay Fall');
  await cs.createClassSchedule({ title: 'Stay Wed', dayOfWeek: 'wednesday', semesterId: sem.id });
  const classId = await cs.createClass({ day: 'wednesday', hourPosition: 1, className: 'Stay Pottery', semesterId: sem.id, registrationOpen: true });
  await db.prepare('UPDATE classes SET allow_parent_register = 1, allow_cancel = 1, teacher_slots = 2 WHERE id = ?').run(classId);
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Stay') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Sal Stay', 'SS9', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Sky Stay', 'SK9', 'student', ?, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'stay@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'stay@example.com', password: 'testpassword123' });
  const page = (await agent.get('/parent/classes')).text;
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page)[1];
  const back = `/parent/classes?day=wednesday&semesterId=${sem.id}&openClass=${classId}&`;

  const reg = await agent.post(`/parent/classes/${classId}/register`).type('form').send({ _csrf: csrf, studentId: kid, day: 'wednesday' });
  assert.ok(reg.headers.location.startsWith(back), reg.headers.location);
  const frag = (await agent.get(`/parent/classes/${classId}/fragment?day=wednesday`)).text;
  assert.match(frag, /data-withdraw-btn>Withdraw<\/button>/, 'the reopened popup shows Withdraw');

  const join = await agent.post(`/parent/classes/${classId}/join`).type('form').send({ _csrf: csrf, memberId: parent, role: 'teacher', day: 'wednesday' });
  assert.ok(join.headers.location.startsWith(back), join.headers.location);
  const leave = await agent.post(`/parent/classes/${classId}/leave`).type('form').send({ _csrf: csrf, memberId: parent, day: 'wednesday' });
  assert.ok(leave.headers.location.startsWith(back), leave.headers.location);
});
