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

test('teacher dropdown adds parents registered to teach on chosen days; the checkbox gives the section\'s parents (never students) the teacher portal', async () => {
  const { createClass, addStaff, setEnrollment } = require('../utils/classSchedule');
  const a = await admin();
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Teach Spring') RETURNING id").get()).id;
  const grid = (await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Teach Spring - Wednesday', 'wednesday', ?) RETURNING id").get(sem)).id;
  const page = await request(app).get('/main-admin/sections').set('Cookie', a.cookie);
  assert.match(page.text, /name="grantsTeacherPortal"/, 'the checkbox stays');
  assert.match(page.text, new RegExp(`name="autoTeacherScheduleIds" value="${grid}"`));

  // Dropdown only: teachers join the section, nobody gets the portal.
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Spring Teachers', autoTeacherScheduleIds: String(grid), _csrf: a.csrf });
  const id = (await db.prepare("SELECT id FROM sections WHERE name = 'Spring Teachers'").get()).id;
  const detail = await request(app).get(`/main-admin/sections/${id}`).set('Cookie', a.cookie);
  assert.match(detail.text, new RegExp(`name="autoTeacherScheduleIds" value="${grid}" checked`));
  assert.match(detail.text, /Automatically add parents registered to teach a class on/);
  assert.match(detail.text, /Give access to the Co-op Teacher Portal/);

  const fam = await family();
  const parent = await addMember('parent', fam);
  const kid = await addMember('student', fam);
  const parentAcct = await login(parent);
  const kidAcct = await login(kid);
  const assistantFam = await family();
  const assistant = await addMember('parent', assistantFam);

  const cls = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Teach Art', semesterId: sem });
  await addStaff(cls, parent, 'teacher');
  await addStaff(cls, assistant, 'assistant');
  await setEnrollment(cls, [kid]);
  assert.equal(await inSection(parent, id), true);
  assert.equal(await inSection(kid, id), true, 'listed with their family');
  assert.equal(await inSection(assistant, id), false, 'only parents registered to teach');
  assert.equal(await hasTeacher(parentAcct), false, 'the dropdown alone gives no portal');

  // Checkbox on: the section's parents get the teacher portal, students never.
  await request(app).post(`/main-admin/sections/${id}/edit`).set('Cookie', a.cookie).type('form').send({ name: 'Spring Teachers', autoTeacherScheduleIds: String(grid), grantsTeacherPortal: '1', _csrf: a.csrf });
  assert.equal(await hasTeacher(parentAcct), true);
  assert.equal(await hasTeacher(kidAcct), false, 'a student never gets the teacher portal');

  // Leaving the section takes it back.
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

test('Sections count families, and a section lists families by the primary parent\'s last name with the rest in a dropdown', async () => {
  const a = await admin();
  await request(app).post('/main-admin/sections/new').set('Cookie', a.cookie).type('form').send({ name: 'Family Count', _csrf: a.csrf });
  const id = (await db.prepare("SELECT id FROM sections WHERE name = 'Family Count'").get()).id;
  const mk = async (fam, name, type, primary) => {
    const code = await generateMemberCode();
    return (await db.prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, ?, ?, ?, 1) RETURNING id').get(name, code, code, type, fam, primary ? 1 : 0)).id;
  };
  const famZ = await family();
  const zed = await mk(famZ, 'Amy Zimmer', 'parent', true);
  await mk(famZ, 'Bob Zimmer', 'parent', false);
  await mk(famZ, 'Cal Zimmer', 'student', false);
  const famA = await family();
  const abe = await mk(famA, 'Zoe Adams', 'parent', true);
  await mk(famA, 'Kid Adams', 'student', false);
  for (const m of [zed, abe]) await request(app).post(`/main-admin/sections/${id}/members/add`).set('Cookie', a.cookie).type('form').send({ memberId: String(m), _csrf: a.csrf });

  const list = await request(app).get('/main-admin/sections').set('Cookie', a.cookie);
  assert.match(list.text, /<th>Families<\/th>/);
  assert.match(list.text, new RegExp(`href="/main-admin/sections/${id}">Family Count</a>[^]*?<td>2</td>`));

  const page = await request(app).get(`/main-admin/sections/${id}`).set('Cookie', a.cookie);
  assert.match(page.text, /Families \(2\)/);
  const heads = [...page.text.matchAll(/<span class="section-family-name">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(heads, ['Zoe Adams', 'Amy Zimmer'], 'sorted by the primary parent\'s last name');

  // A primary parent who is also an admin still heads their family.
  const famM = await family();
  await mk(famM, 'Al Moss', 'parent', false);
  const adminPrimary = await mk(famM, 'Bea Moss', 'admin', true);
  await request(app).post(`/main-admin/sections/${id}/members/add`).set('Cookie', a.cookie).type('form').send({ memberId: String(adminPrimary), _csrf: a.csrf });
  const page2 = await request(app).get(`/main-admin/sections/${id}`).set('Cookie', a.cookie);
  const heads2 = [...page2.text.matchAll(/<span class="section-family-name">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.ok(heads2.includes('Bea Moss') && !heads2.includes('Al Moss'));
  assert.match(page.text, /<details class="section-family">[^]*?Bob Zimmer[^]*?Cal Zimmer/);
});

test('one-time backfill: families with nobody in a Fall 2026 Monday/Wednesday class join the default section, once', async () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261231640000_default_section_backfill.sql'), 'utf8');
  await db.prepare("DELETE FROM app_settings WHERE key = 'default_section_backfill_done'").run();
  await db.prepare('UPDATE sections SET is_default = false').run();
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2026') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2027 BF') RETURNING id").get()).id;
  const { createClass, setEnrollment, addStaff } = require('../utils/classSchedule');
  const monFall = await createClass({ day: 'monday', hourPosition: 1, className: 'BF Mon', semesterId: fall });
  const friFall = await createClass({ day: 'friday', hourPosition: 1, className: 'BF Fri', semesterId: fall });
  const monSpring = await createClass({ day: 'monday', hourPosition: 2, className: 'BF Spring', semesterId: spring });

  const fEnrolled = await family(); const pEnrolled = await addMember('parent', fEnrolled); const kEnrolled = await addMember('student', fEnrolled);
  const fTeach = await family(); const pTeach = await addMember('parent', fTeach);
  const fNone = await family(); const pNone = await addMember('parent', fNone); const kNone = await addMember('student', fNone);
  const fFriday = await family(); const pFri = await addMember('parent', fFriday); const kFri = await addMember('student', fFriday);
  const fSpring = await family(); const pSpr = await addMember('parent', fSpring); const kSpr = await addMember('student', fSpring);
  await setEnrollment(monFall, [kEnrolled]);
  await addStaff(monFall, pTeach, 'teacher');
  await setEnrollment(friFall, [kFri]);
  await setEnrollment(monSpring, [kSpr]);

  // No default yet: nothing happens, and it will try again.
  await db.exec(sql);
  assert.ok(!(await db.prepare("SELECT 1 FROM app_settings WHERE key = 'default_section_backfill_done'").get()));

  const id = (await db.prepare("INSERT INTO sections (name, is_default) VALUES ('New Members BF', true) RETURNING id").get()).id;
  await db.exec(sql);
  for (const m of [pNone, kNone, pFri, kFri, pSpr, kSpr]) assert.equal(await inSection(m, id), true);
  for (const m of [pEnrolled, kEnrolled, pTeach]) assert.equal(await inSection(m, id), false, 'already registered for fall Mon/Wed');
  assert.ok(await db.prepare("SELECT 1 FROM app_settings WHERE key = 'default_section_backfill_done'").get());

  // Only once: removing someone and re-running doesn't add them back.
  await db.prepare('DELETE FROM member_sections WHERE member_id = ? AND section_id = ?').run(pNone, id);
  await db.exec(sql);
  assert.equal(await inSection(pNone, id), false);
  await db.prepare('UPDATE sections SET is_default = false WHERE id = ?').run(id);
});
