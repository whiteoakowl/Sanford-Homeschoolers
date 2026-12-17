// A real request: "Make sure all member have homeschool management portal
// access. This should automatically be on everyone's account, except
// students." Family School Management comes with the 'parent' role, so a
// non-student login missing it gets it back at sign-in and whenever an
// admin replaces its portals; a student's login never gets it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `family-school-access-all-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `family-school-access-all-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { setMemberRoles } = require('../utils/portalPermissions');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function makeLogin(name, type, email) {
  const { lastInsertRowid: familyId } = await db.prepare('INSERT INTO families (name) VALUES (?)').run(`${name} Family`);
  const { lastInsertRowid: memberId } = await db
    .prepare('INSERT INTO members (name, barcode, member_type, family_id, email) VALUES (?, ?, ?, ?, ?)')
    .run(name, name, type, familyId, email);
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, ?, 'active')").run(memberId, email, hashPassword('pw-123456'));
  return memberId;
}

async function roleKeys(memberId) {
  const rows = await db
    .prepare(
      `SELECT r.key FROM roles r JOIN member_account_roles mar ON mar.role_id = r.id
       JOIN member_accounts ma ON ma.id = mar.member_account_id WHERE ma.member_id = ?`
    )
    .all(memberId);
  return rows.map((r) => r.key).sort();
}

test('a parent login with no portals gets Family School Management at sign-in', async () => {
  const memberId = await makeLogin('Noportal Parent', 'parent', 'noportal@example.com');
  assert.deepEqual(await roleKeys(memberId), []);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'noportal@example.com', password: 'pw-123456' });
  const res = await agent.get('/portal');
  assert.ok((await roleKeys(memberId)).includes('parent'));
  if (res.status === 200) assert.match(res.text, /Family School/);
  else assert.match(res.headers.location || '', /parent|family-school|portal/);
});

test('a student login never gets it', async () => {
  const memberId = await makeLogin('Solo Student', 'student', 'solostudent@example.com');
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'solostudent@example.com', password: 'pw-123456' });
  await agent.get('/portal');
  assert.ok(!(await roleKeys(memberId)).includes('parent'));
});

test('replacing a parent\'s portals keeps Family School Management', async () => {
  const memberId = await makeLogin('Teacher Parent', 'parent', 'teacherparent@example.com');
  const teacher = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
  await setMemberRoles(memberId, [teacher.id], null);
  assert.deepEqual(await roleKeys(memberId), ['parent', 'teacher']);
});

test('the boot migration grants it to existing non-student logins', async () => {
  const memberId = await makeLogin('Backfill Parent', 'parent', 'backfillparent@example.com');
  const studentId = await makeLogin('Backfill Kid', 'student', 'backfillkid@example.com');
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261231700000_family_school_for_all_members.sql'), 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  assert.deepEqual(await roleKeys(memberId), ['parent']);
  assert.deepEqual(await roleKeys(studentId), []);
});
