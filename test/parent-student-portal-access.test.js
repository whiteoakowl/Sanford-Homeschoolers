// A real request: "Parents can access student portal. All parents get
// access to student portal. When parent clicks on student portal in the
// portal picker it will show a list of that parent's students to choose
// from. They can then click that student and the student portal will
// open to that student's settings."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `parent-student-portal-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `parent-student-portal-test-uploads-${process.pid}`);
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

let n = 0;
async function family({ adminToo = false, roles: roleKeys = null } = {}) {
  n += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Picker Family ${n}`)).id;
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES (?, ?, 'parent', ?, 1, 1) RETURNING id").get(`Picker Parent ${n}`, `pick-p-${n}`, familyId)).id;
  const kidA = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, grade_level, active) VALUES (?, ?, 'student', ?, '4th', 1) RETURNING id").get(`Avery Kid ${n}`, `pick-a-${n}`, familyId)).id;
  const kidB = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, grade_level, active) VALUES (?, ?, 'student', ?, '8th', 1) RETURNING id").get(`Blake Kid ${n}`, `pick-b-${n}`, familyId)).id;
  const email = `picker-${n}@example.com`;
  const acctId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(parentId, email, hashPassword('testpassword123'))).id;
  for (const key of roleKeys || (adminToo ? ['parent', 'main_admin'] : ['parent'])) {
    const role = await db.prepare('SELECT id FROM roles WHERE key = ?').get(key);
    await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(acctId, role.id);
  }
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email, password: 'testpassword123' });
  const page = await agent.get('/portal/students');
  const csrf = (/name="csrf-token" content="([^"]*)"/.exec(page.text) || [])[1];
  return { agent, csrf, kidA, kidB, page };
}

test('a parent opens Student Portal from the picker, chooses a student, and sees that student\'s portal', async () => {
  const f = await family({ adminToo: true });
  const portals = await f.agent.get('/portal');
  assert.match(portals.text, /href="\/portal\/students"/);
  assert.equal(f.page.status, 200);
  assert.match(f.page.text, /Avery Kid/);
  assert.match(f.page.text, /Blake Kid/);

  // No student chosen yet: Student Portal pages go to the picker.
  const before = await f.agent.get('/student').set('Accept', 'text/html');
  assert.equal(before.status, 302);
  assert.equal(before.headers.location, '/portal/students');

  const pick = await f.agent.post(`/portal/students/${f.kidB}`).type('form').send({ _csrf: f.csrf });
  assert.equal(pick.headers.location, '/student');
  const home = await f.agent.get('/student');
  assert.equal(home.status, 200);
  assert.match(home.text, /Blake Kid/);
  assert.match(home.text, /Viewing Blake Kid \d+'s Student Portal/);

  // Parent Portal is unchanged.
  const parentHome = await f.agent.get('/parent');
  assert.equal(parentHome.status, 200);
  assert.doesNotMatch(parentHome.text, /acting-student-bar/);
});

test('a parent cannot open another family\'s student', async () => {
  const mine = await family();
  const other = await family();
  const res = await mine.agent.post(`/portal/students/${other.kidA}`).type('form').send({ _csrf: mine.csrf });
  assert.equal(res.headers.location, '/portal/students');
  const home = await mine.agent.get('/student').set('Accept', 'text/html');
  assert.equal(home.headers.location, '/portal/students');
});

// A real request: "It also didn't ask me which student portal is wanted
// to see." An adult who also holds the Student role still picks, and a
// Main Admin can open any student's portal.
test('an adult holding the Student role too is still asked which student', async () => {
  const f = await family({ roles: ['parent', 'student'] });
  assert.equal(f.page.status, 200);
  assert.match(f.page.text, /Avery Kid/);
  const before = await f.agent.get('/student').set('Accept', 'text/html');
  assert.equal(before.headers.location, '/portal/students');
  const portals = await f.agent.get('/portal');
  assert.match(portals.text, /href="\/portal\/students"/);
});

test('a Main Admin with no children of their own picks any student', async () => {
  const other = await family();
  const admin = await family({ roles: ['main_admin'] });
  await db.prepare('UPDATE members SET active = 0 WHERE id IN (?, ?)').run(admin.kidA, admin.kidB);
  admin.page = await admin.agent.get('/portal/students');
  assert.equal(admin.page.status, 200);
  assert.match(admin.page.text, new RegExp(`Blake Kid ${n - 1}`));
  const pick = await admin.agent.post(`/portal/students/${other.kidA}`).type('form').send({ _csrf: admin.csrf });
  assert.equal(pick.headers.location, '/student');
  const home = await admin.agent.get('/student');
  assert.equal(home.status, 200);
  assert.match(home.text, /Viewing Avery Kid \d+'s Student Portal/);
});

test('a parent who is also a Main Admin sees only their own children in the Student Portal picker', async () => {
  const other = await family();
  const otherN = n;
  const adminParent = await family({ adminToo: true });
  assert.equal(adminParent.page.status, 200);
  assert.match(adminParent.page.text, new RegExp(`Avery Kid ${n}\\b`));
  assert.match(adminParent.page.text, new RegExp(`Blake Kid ${n}\\b`));
  assert.doesNotMatch(adminParent.page.text, new RegExp(`Avery Kid ${otherN}\\b`));
  const pick = await adminParent.agent.post(`/portal/students/${other.kidA}`).type('form').send({ _csrf: adminParent.csrf });
  assert.equal(pick.headers.location, '/portal/students');
  const own = await adminParent.agent.post(`/portal/students/${adminParent.kidA}`).type('form').send({ _csrf: adminParent.csrf });
  assert.equal(own.headers.location, '/student');
});
