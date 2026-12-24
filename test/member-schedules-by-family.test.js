// A real request: "Co-op admin portal. When you click on member schedules
// it should show a list of primary parent name and a dropdown to show the
// families schedules."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-schedules-family-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `member-schedules-family-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { signUpForClass } = require('./fixtures/classSignup');
const { createSemester } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('Member Schedules lists families by primary parent, each a dropdown of the family schedules', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Zeller') RETURNING id").get()).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES ('Dan Zeller', 'z1', 'parent', 1, ?, 0)").run(fam);
  await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES ('Amy Zeller', 'z2', 'parent', 1, ?, 1)").run(fam);
  await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id) VALUES ('Kid Zeller', 'z3', 'student', 1, ?)").run(fam);
  const fam2 = (await db.prepare("INSERT INTO families (name) VALUES ('Abbott') RETURNING id").get()).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES ('Beth Abbott', 'a1', 'parent', 1, ?, 1)").run(fam2);
  // Only families signed up for a class are listed.
  await signUpForClass(db, (await db.prepare("SELECT id FROM members WHERE name = 'Kid Zeller'").get()).id);
  await signUpForClass(db, (await db.prepare("SELECT id FROM members WHERE name = 'Beth Abbott'").get()).id);

  const res = await request(app).get('/admin/schedule?tab=members').set('Cookie', cookie);
  assert.equal(res.status, 200);
  // The first page is the name grid: one link per family, its primary parent.
  const summaries = [...res.text.matchAll(/class="ms-name-link[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1].trim());
  assert.ok(summaries.includes('Amy Zeller'), 'the primary parent names the family');
  assert.ok(!summaries.includes('Dan Zeller') && !summaries.includes('Kid Zeller'), 'other members are inside the family, not separate entries');
  assert.ok(summaries.indexOf('Beth Abbott') < summaries.indexOf('Amy Zeller'), 'sorted by last name');
  // Clicking the name opens that family's schedules.
  const opened = await request(app).get(`/admin/schedule?tab=members&open=f${fam}`).set('Cookie', cookie);
  const zeller = /<details class="ms-family" open>\s*<summary>\s*<span class="ms-family-name">[\s\S]*?Amy Zeller[\s\S]*?<\/details>/.exec(opened.text)[0];
  assert.match(zeller, /3 members/);
  const order = ['Amy Zeller', 'Dan Zeller', 'Kid Zeller'].map((n) => zeller.indexOf(`>${n}<`));
  assert.ok(order.every((i) => i > -1) && order[0] < order[1] && order[1] < order[2], 'primary parent first, then parents, then students');

  const one = await request(app).get(`/admin/schedule?tab=members&familyId=${fam}`).set('Cookie', cookie);
  assert.match(one.text, /<details class="ms-family" open>/, 'a single family opens automatically');
});

// A real request: "Member schedules, class should be separated by semester."
test('a member\'s Schedule Card shows only the semester picked in the Filter', async () => {
  const { createClass, setEnrollment } = require('../utils/classSchedule');
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2026') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2027') RETURNING id").get()).id;
  for (const sem of [fall, spring]) await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Monday', 'monday', ?)").run(sem);
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Semesterson') RETURNING id").get()).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id) VALUES ('Sem Kid', 'semk', 'student', 1, ?) RETURNING id").get(fam)).id;
  const a = await createClass({ day: 'monday', hourPosition: 1, className: 'Fall Art', room: 'R1', semesterId: fall });
  const b = await createClass({ day: 'monday', hourPosition: 2, className: 'Spring Robotics', room: 'R2', semesterId: spring });
  await setEnrollment(a, [kid]);
  await setEnrollment(b, [kid]);
  // A later real request: "Add filter by semester to the filter buttons."
  // Each member's Schedule Card shows only the picked semester's classes.
  const card = async (semesterId) => {
    const res = await request(app).get(`/admin/schedule?tab=members&familyId=${fam}&semesterId=${semesterId}`).set('Cookie', cookie);
    assert.equal(res.status, 200);
    return res.text.slice(res.text.indexOf(`data-member-id="${kid}"`));
  };
  const fallCard = await card(fall);
  assert.match(fallCard, /Fall Art/);
  assert.doesNotMatch(fallCard, /Spring Robotics/);
  const springCard = await card(spring);
  assert.match(springCard, /Spring Robotics/);
  assert.doesNotMatch(springCard, /Fall Art/);
});

// A real request: "The member registration list should only show members
// whose family is signed up to teach, assist or their student is signed
// up for a class."
test('Member Schedules lists only families teaching, assisting or with a student in a class that semester', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const sem = await createSemester('Signup Rule Semester');
  const other = await createSemester('Signup Rule Other');
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Monday', 'monday', ?)").run(sem.id);
  const addFamily = async (name) => {
    const famId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(name)).id;
    const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES (?, ?, 'parent', 1, ?, 1) RETURNING id").get(`${name} Parent`, `${name}-p`, famId)).id;
    const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id) VALUES (?, ?, 'student', 1, ?) RETURNING id").get(`${name} Kid`, `${name}-k`, famId)).id;
    return { parent, kid };
  };
  const teaching = await addFamily('Teachfam');
  const enrolled = await addFamily('Enrollfam');
  await addFamily('Idlefam');
  const elsewhere = await addFamily('Otherfam');
  const cls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('monday', 1, 'Rule Class', ?) RETURNING id").get(sem.id)).id;
  const otherCls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('monday', 1, 'Other Class', ?) RETURNING id").get(other.id)).id;
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(cls, teaching.parent);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, enrolled.kid);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(otherCls, elsewhere.kid);

  const res = await request(app).get(`/admin/schedule?tab=members&semesterId=${sem.id}`).set('Cookie', cookie);
  const list = /<nav class="ms-name-grid"[\s\S]*?<\/nav>/.exec(res.text)[0];
  assert.match(list, /Teachfam Parent/, 'a family teaching a class');
  const teachFamily = await request(app).get(`/admin/schedule?tab=members&semesterId=${sem.id}&open=f${(await db.prepare('SELECT family_id FROM members WHERE id = ?').get(teaching.parent)).family_id}`).set('Cookie', cookie);
  assert.match(teachFamily.text.slice(teachFamily.text.indexOf('id="ms-open"')), /Teachfam Kid/, 'the whole family is listed');
  assert.match(list, /Enrollfam Parent/, 'a family whose student is in a class');
  assert.doesNotMatch(list, /Idlefam/, 'a family signed up for nothing is left out');
  assert.doesNotMatch(list, /Otherfam/, 'a class in another semester does not count');
});
