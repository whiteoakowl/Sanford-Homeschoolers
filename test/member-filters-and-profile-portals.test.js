// A real request: "Filter button on member page in both admin portals...
// Child grade and age should be dropdown menus to choose multiple...
// parent, primary parent, student, teacher and admin... family...
// member... the semester they are signed up for." And: "When you click on
// a member profile it doesn't show the family school management portal
// listed."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-filters-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `member-filters-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, setEnrollment } = require('../utils/classSchedule');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function login() {
  const res = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  return res.headers['set-cookie'];
}
const add = async (name, type, familyId, extra = {}) =>
  (await db.prepare('INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, grade_level, birthday, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1) RETURNING id').get(name, name, type, familyId, extra.primary ? 1 : 0, extra.grade || null, extra.birthday || null)).id;

test('Main Admin Members filter: multi-choice type, grade, age, family, member and signed-up semester', async () => {
  const cookie = await login();
  const famA = (await db.prepare("INSERT INTO families (name) VALUES ('Filta') RETURNING id").get()).id;
  const famB = (await db.prepare("INSERT INTO families (name) VALUES ('Filtb') RETURNING id").get()).id;
  await add('Fil Primary', 'parent', famA, { primary: true });
  await add('Fil Second', 'parent', famA);
  const kidA = await add('Fil KidThird', 'student', famA, { grade: '3rd', birthday: '2017-03-01' });
  await add('Fil KidFifth', 'student', famB, { grade: '5th', birthday: '2015-03-01' });
  const teacher = await add('Fil Teacher', 'parent', famB);
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Filter Spring') RETURNING id").get()).id;
  const classId = await createClass({ day: 'monday', hourPosition: 1, className: 'Filter Class', semesterId: sem });
  await setEnrollment(classId, [kidA]);
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(classId, teacher);

  const names = async (qs) => {
    const res = await request(app).get(`/main-admin/members?tab=members&pageSize=all&${qs}`).set('Cookie', cookie);
    assert.equal(res.status, 200);
    return ['Fil Primary', 'Fil Second', 'Fil KidThird', 'Fil KidFifth', 'Fil Teacher'].filter((n) => res.text.includes(`class="member-row-name-link" href="` ) && new RegExp(`class="member-row-name-link" href="[^"]+">${n}<`).test(res.text));
  };
  assert.deepEqual(await names('types=primary_parent&q=fil'), ['Fil Primary']);
  assert.deepEqual(await names('types=student&types=teacher&q=fil'), ['Fil KidThird', 'Fil KidFifth', 'Fil Teacher']);
  assert.deepEqual(await names('grades=3rd&grades=5th&q=fil'), ['Fil KidThird', 'Fil KidFifth']);
  assert.deepEqual(await names(`family=${famB}&q=fil`), ['Fil KidFifth', 'Fil Teacher']);
  assert.deepEqual(await names(`signedUpSemesterId=${sem}&q=fil`), ['Fil Primary', 'Fil Second', 'Fil KidThird', 'Fil Teacher']);

  const page = await request(app).get('/main-admin/members?tab=members').set('Cookie', cookie);
  for (const name of ['types', 'grades', 'ages']) assert.match(page.text, new RegExp(`name="${name}" value=`));
  assert.match(page.text, /name="signedUpSemesterId"/);
  assert.match(page.text, /id="member-filter-family"/);
  assert.match(page.text, /id="member-filter-member"/);

  const coop = await request(app).get('/admin/members?semesterId=all').set('Cookie', cookie);
  assert.equal(coop.status, 200);
  for (const name of ['types', 'grades', 'ages']) assert.match(coop.text, new RegExp(`name="${name}" value=`));
  assert.match(coop.text, /name="signedUpSemesterId"/);
});

test('a parent\'s profile lists Family School Management under Portal Roles', async () => {
  const cookie = await login();
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Profilefsm') RETURNING id").get()).id;
  const parent = await add('Profile FSM Parent', 'parent', fam, { primary: true });
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, 'profile-fsm@example.com', ?, 'active') RETURNING id").get(parent, hashPassword('x12345678'))).id;
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(accountId, parentRole.id);
  for (const url of [`/main-admin/members/${parent}`, `/admin/members/${parent}`]) {
    const res = await request(app).get(url).set('Cookie', cookie);
    assert.equal(res.status, 200, url);
    assert.match(res.text, /<li>Family School Management<\/li>/, url);
  }
});
