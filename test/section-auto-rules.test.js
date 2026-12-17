// A real request: "Member sections. Be able to check one of these sections
// as a default and every new member is added to this section... choose
// grade levels... As well as ages... giving automatically access to
// teacher portal... The section settings apply to parent's only."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `section-auto-rules-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `section-auto-rules-up-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

async function admin() {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get('/main-admin/sections').set('Cookie', cookie);
  return { cookie, csrf: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

let n = 0;
async function addMember(type, familyId, extra = {}) {
  n += 1;
  const code = await generateMemberCode();
  return (
    await db
      .prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, birthday, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1) RETURNING id')
      .get(`Sec Person${n}`, code, code, type, familyId, extra.grade || null, extra.birthday || null)
  ).id;
}
let famN = 0;
async function family() {
  famN += 1;
  return (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Sec Fam ${famN}`)).id;
}
async function inSection(memberId, sectionId) {
  return !!(await db.prepare('SELECT 1 FROM member_sections WHERE member_id = ? AND section_id = ?').get(memberId, sectionId));
}
async function login(memberId) {
  const email = `sec${memberId}@example.com`;
  return (
    await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, ?, 'active') RETURNING id").get(memberId, email, await hashPassword('pw-123456'))
  ).id;
}
async function hasTeacher(accountId) {
  return !!(await db.prepare("SELECT 1 FROM member_account_roles mar JOIN roles r ON r.id = mar.role_id WHERE mar.member_account_id = ? AND r.key = 'teacher'").get(accountId));
}

test('default section: every new member joins it, and only one section is the default', async () => {
  const a = await admin();
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Everyone A', isDefault: '1', _csrf: a.csrf });
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Everyone B', isDefault: '1', _csrf: a.csrf });
  const rows = await db.prepare("SELECT name, is_default FROM sections WHERE name LIKE 'Everyone %' ORDER BY name").all();
  assert.deepEqual(rows.map((r) => [r.name, !!r.is_default]), [['Everyone A', false], ['Everyone B', true]]);
  const b = rows.find((r) => r.name === 'Everyone B');
  const bId = (await db.prepare("SELECT id FROM sections WHERE name = 'Everyone B'").get()).id;
  assert.ok(b);
  const fresh = await addMember('parent', await family());
  assert.equal(await inSection(fresh, bId), true);
  await db.prepare('UPDATE sections SET is_default = false').run();
});

test('grade/age rules add the student\'s whole family', async () => {
  const a = await admin();
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Middle School', _csrf: a.csrf });
  const id = (await db.prepare("SELECT id FROM sections WHERE name = 'Middle School'").get()).id;
  const page = await request(app).get(`/main-admin/sections/${id}`).set('Cookie', a.cookie);
  assert.match(page.text, /name="autoGradeLevels" value="6th"/);
  assert.match(page.text, /name="autoAges" value="12"/);
  assert.match(page.text, /Give access to the Co-op Teacher Portal/);
  assert.match(page.text, /Default section/);

  const famA = await family();
  const parentA = await addMember('parent', famA);
  const kidA = await addMember('student', famA, { grade: '6th' });
  const famB = await family();
  const parentB = await addMember('parent', famB);
  await addMember('student', famB, { grade: '2nd' });

  await request(app).post(`/main-admin/sections/${id}/edit`).set('Cookie', a.cookie).type('form').send({ name: 'Middle School', autoGradeLevels: ['6th', '7th'], _csrf: a.csrf });
  assert.equal(await inSection(parentA, id), true);
  assert.equal(await inSection(kidA, id), true);
  assert.equal(await inSection(parentB, id), false);

  // A new family whose student is 12 today joins as soon as they're added.
  await request(app).post(`/main-admin/sections/${id}/edit`).set('Cookie', a.cookie).type('form').send({ name: 'Middle School', autoGradeLevels: '6th', autoAges: '12', _csrf: a.csrf });
  const d = new Date();
  const bday = `${d.getFullYear() - 12}-01-01`;
  const famC = await family();
  const parentC = await addMember('parent', famC);
  await addMember('student', famC, { birthday: bday });
  assert.equal(await inSection(parentC, id), true);
});

test('teacher portal access goes to parents only, and is taken back when they leave the section', async () => {
  const a = await admin();
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Teachers', grantsTeacherPortal: '1', _csrf: a.csrf });
  const id = (await db.prepare("SELECT id FROM sections WHERE name = 'Teachers'").get()).id;
  const fam = await family();
  const parent = await addMember('parent', fam);
  const kid = await addMember('student', fam);
  const parentAcct = await login(parent);
  const kidAcct = await login(kid);

  await request(app).post(`/main-admin/sections/${id}/members/add`).set('Cookie', a.cookie).type('form').send({ memberId: String(parent), _csrf: a.csrf });
  assert.equal(await inSection(kid, id), true, 'the student is listed with their family');
  assert.equal(await hasTeacher(parentAcct), true);
  assert.equal(await hasTeacher(kidAcct), false, 'a student never gets the teacher portal from a section');

  await request(app).post(`/main-admin/sections/${id}/members/${parent}/remove`).set('Cookie', a.cookie).type('form').send({ _csrf: a.csrf });
  assert.equal(await hasTeacher(parentAcct), false);

  // A teacher login an admin gave by hand is never taken away.
  const fam2 = await family();
  const p2 = await addMember('parent', fam2);
  const acct2 = await login(p2);
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(acct2, role.id);
  await request(app).post(`/main-admin/sections/${id}/members/add`).set('Cookie', a.cookie).type('form').send({ memberId: String(p2), _csrf: a.csrf });
  await request(app).post(`/main-admin/sections/${id}/members/${p2}/remove`).set('Cookie', a.cookie).type('form').send({ _csrf: a.csrf });
  assert.equal(await hasTeacher(acct2), true);
});
