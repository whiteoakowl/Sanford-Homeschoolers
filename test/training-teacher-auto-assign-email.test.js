// Real requests: "Training settings option. Automatically assign parents
// who are registered to teach for this semester. Drop down shows
// semester/day options." and "When a member has been assigned a training
// they should receive an email letting them know, a link, image."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `training-teach-auto-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `training-teach-auto-up-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode, hashPassword } = { ...require('../utils/members'), ...require('../utils/portalAuth') };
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
async function parentWithLogin() {
  n += 1;
  const code = await generateMemberCode();
  const id = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES (?, ?, ?, 'parent', 1) RETURNING id").get(`Teach Parent${n}`, code, code)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(id, `teach${n}@example.com`, hashPassword('testpassword123'))).id;
  return { id, acct };
}
const assigned = async (t, m) => !!(await db.prepare('SELECT 1 FROM training_assignments WHERE training_id = ? AND member_id = ?').get(t, m));
const emailsTo = async (acct) => (await db.prepare('SELECT subject, body_html, recipient_account_ids FROM email_campaigns').all()).filter((e) => JSON.parse(e.recipient_account_ids).includes(acct));

test('teach rule: parents teaching on the picked Semester / Day get the training (and an email); others do not', async () => {
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Teach Fall 2027') RETURNING id").get()).id;
  const monday = (await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Teach Mon', 'monday', ?) RETURNING id").get(sem)).id;
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Teach Wed', 'wednesday', ?)").run(sem);
  const monCls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('monday', 1, 'Teach Art', ?) RETURNING id").get(sem)).id;
  const wedCls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES ('wednesday', 1, 'Teach Math', ?) RETURNING id").get(sem)).id;
  const id = await T.createTraining({ title: 'Teacher Orientation', passingScore: 80 });

  const before = await parentWithLogin();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(monCls, before.id);
  const wedTeacher = await parentWithLogin();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(wedCls, wedTeacher.id);

  const a = await admin(`/main-admin/training/${id}/builder`);
  const page = await request(app).get(`/main-admin/training/${id}/builder`).set('Cookie', a.cookie);
  assert.match(page.text, /Automatically assign parents who are registered to teach in/);
  assert.match(page.text, new RegExp(`name="autoTeachScheduleIds" value="${monday}"`));
  assert.match(page.text, /Teach Fall 2027 - Monday/);
  await request(app).post(`/main-admin/training/${id}/update`).set('Cookie', a.cookie).type('form')
    .send({ title: 'Teacher Orientation', passingScore: '80', videoCompletionThreshold: '95', autoTeachScheduleIds: String(monday), _csrf: a.csrf });
  assert.equal(await assigned(id, before.id), true, 'already teaching Monday: assigned on save');
  assert.equal(await assigned(id, wedTeacher.id), false, 'Wednesday teacher not included');
  const mail = await emailsTo(before.acct);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /New Training Assigned: Teacher Orientation/);
  assert.match(mail[0].body_html, /<img src="[^"]+"/);
  assert.match(mail[0].body_html, /href="[^"]*\/training\/mine"/);

  // Signs up to teach later: assigned right away, emailed once.
  const later = await parentWithLogin();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'assistant')").run(monCls, later.id);
  assert.equal(await assigned(id, later.id), true);
  await T.sendPendingAssignmentEmails();
  await T.sendPendingAssignmentEmails();
  assert.equal((await emailsTo(later.acct)).length, 1, 'one email, never repeated');
});

test('an admin assigning a training emails the member once', async () => {
  const id = await T.createTraining({ title: 'Safety Basics', passingScore: 80 });
  const p = await parentWithLogin();
  await T.assignTrainingToMembers(id, [p.id], '2027-02-03');
  await T.assignTrainingToMembers(id, [p.id], '2027-02-03');
  const mail = await emailsTo(p.acct);
  assert.equal(mail.length, 1);
  assert.match(mail[0].body_html, /Due 2-3-2027/);
});
