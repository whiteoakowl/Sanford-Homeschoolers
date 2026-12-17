// A real request: "Add a condition in trainings that if a parent signs up
// for a particular semester or an option for a particular event. They
// will be assigned to that training automatically."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `training-auto-assign-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `training-auto-assign-up-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const T = require('../utils/training');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

async function admin(base) {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get(base).set('Cookie', cookie);
  return { cookie, csrf: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

let n = 0;
async function addMember(type, familyId) {
  n += 1;
  const code = await generateMemberCode();
  return (
    await db
      .prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES (?, ?, ?, ?, ?, 1) RETURNING id')
      .get(`Train Person${n}`, code, code, type, familyId)
  ).id;
}
async function family() {
  n += 1;
  return (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Train Fam ${n}`)).id;
}
async function assigned(trainingId, memberId) {
  return !!(await db.prepare('SELECT 1 FROM training_assignments WHERE training_id = ? AND member_id = ?').get(trainingId, memberId));
}
const settings = (extra) => ({ title: 'Auto Training', passingScore: '80', videoCompletionThreshold: '95', ...extra });

test('semester rule: a family registering for a class (or a parent teaching) assigns the training to its parents, never students', async () => {
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Train Fall 2027') RETURNING id").get()).id;
  const other = (await db.prepare("INSERT INTO semesters (title) VALUES ('Train Spring 2028') RETURNING id").get()).id;
  const cls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('monday', 1, 'Train Art', ?) RETURNING id").get(sem)).id;
  const otherCls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('monday', 2, 'Train Math', ?) RETURNING id").get(other)).id;
  const id = await T.createTraining({ title: 'Fall Safety', passingScore: 80 });

  // Already registered before the rule was set: picked up when it's saved.
  const famA = await family();
  const parentA = await addMember('parent', famA);
  const kidA = await addMember('student', famA);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, kidA);

  const a = await admin(`/main-admin/training/${id}/builder`);
  const page = await request(app).get(`/main-admin/training/${id}/builder`).set('Cookie', a.cookie);
  assert.match(page.text, /Automatically assign parents who register for classes in/);
  assert.match(page.text, new RegExp(`name="autoSemesterIds" value="${sem}"`));
  await request(app).post(`/main-admin/training/${id}/update`).set('Cookie', a.cookie).type('form')
    .send({ ...settings(), autoSemesterIds: String(sem), _csrf: a.csrf });
  assert.equal(await assigned(id, parentA), true, 'existing family parent assigned on save');
  assert.equal(await assigned(id, kidA), false, 'never the student');

  // Registering afterwards assigns right away.
  const famB = await family();
  const parentB = await addMember('parent', famB);
  const kidB = await addMember('student', famB);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, kidB);
  assert.equal(await assigned(id, parentB), true);

  const teacher = await addMember('parent', await family());
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(cls, teacher);
  assert.equal(await assigned(id, teacher), true, 'a parent teaching that semester');

  // Another semester's class doesn't count.
  const famC = await family();
  const parentC = await addMember('parent', famC);
  const kidC = await addMember('student', famC);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(otherCls, kidC);
  assert.equal(await assigned(id, parentC), false);

  const saved = await request(app).get(`/main-admin/training/${id}/builder`).set('Cookie', a.cookie);
  assert.match(saved.text, new RegExp(`name="autoSemesterIds" value="${sem}" checked`));
});

test('event rule: registering for an event (any option) or one ticket option assigns the parent; the co-op admin builder has it too', async () => {
  const ev = (await db.prepare("INSERT INTO events (title, starts_at, status) VALUES ('Train Field Trip', '2099-03-10 10:00:00', 'published') RETURNING id").get()).id;
  const ev2 = (await db.prepare("INSERT INTO events (title, starts_at, status) VALUES ('Train Gala', '2099-04-10 10:00:00', 'published') RETURNING id").get()).id;
  const chaperone = (await db.prepare("INSERT INTO event_ticket_types (event_id, title) VALUES (?, 'Chaperone') RETURNING id").get(ev2)).id;
  const guest = (await db.prepare("INSERT INTO event_ticket_types (event_id, title) VALUES (?, 'Guest') RETURNING id").get(ev2)).id;
  const id = await T.createTraining({ title: 'Trip Prep', passingScore: 80 });

  const a = await admin(`/admin/training/${id}/builder`);
  const page = await request(app).get(`/admin/training/${id}/builder`).set('Cookie', a.cookie);
  assert.match(page.text, /Automatically assign parents who register for</);
  assert.match(page.text, /Train Field Trip \(3-10-2099\) - any option/);
  assert.match(page.text, /Train Gala \(4-10-2099\) - Chaperone/);
  await request(app).post(`/admin/training/${id}/update`).set('Cookie', a.cookie).type('form')
    .send({ ...settings(), autoEventOptions: [`e:${ev}`, `t:${chaperone}`], _csrf: a.csrf });
  const row = await db.prepare('SELECT auto_event_ids, auto_event_ticket_type_ids FROM trainings WHERE id = ?').get(id);
  assert.deepEqual(row.auto_event_ids.map(Number), [ev]);
  assert.deepEqual(row.auto_event_ticket_type_ids.map(Number), [chaperone]);

  const p1 = await addMember('parent', await family());
  await db.prepare('INSERT INTO event_registrations (event_id, member_id) VALUES (?, ?)').run(ev, p1);
  assert.equal(await assigned(id, p1), true, 'any option of the chosen event');

  const p2 = await addMember('parent', await family());
  await db.prepare('INSERT INTO event_registrations (event_id, member_id, ticket_type_id) VALUES (?, ?, ?)').run(ev2, p2, chaperone);
  assert.equal(await assigned(id, p2), true, 'the chosen option');

  const p3 = await addMember('parent', await family());
  await db.prepare('INSERT INTO event_registrations (event_id, member_id, ticket_type_id) VALUES (?, ?, ?)').run(ev2, p3, guest);
  assert.equal(await assigned(id, p3), false, 'a different option');

  const kid = await addMember('student', await family());
  await db.prepare('INSERT INTO event_registrations (event_id, member_id) VALUES (?, ?)').run(ev, kid);
  assert.equal(await assigned(id, kid), false, 'never a student');
});
