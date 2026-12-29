// Coverage for a real request: "Where an assistant is needed in a class
// its not showing parent name to register" - traced to Parent Portal's
// own class view (views/parent-class-fragment.ejs) only ever letting a
// parent register their CHILDREN for a class, never themselves as
// Teacher/Assistant. That self-signup only existed on the separate
// Co-op Teacher Portal's own "Sign Up to Teach" page, which requires the
// account to already have a 'teacher' portal role - an ordinary parent
// account could never reach it. Adds the same self-signup directly to
// the Parent Portal class view (POST /parent/classes/:id/join), sharing
// utils/classRegistration.js's own joinClassAsStaff with Co-op Teacher Portal's
// route so neither can drift from the other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `parent-portal-staff-signup-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `parent-portal-staff-signup-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function loginAsAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/admin/schedule?tab=monday').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text) };
}

let classCounter = 0;
async function createClass(admin, overrides) {
  classCounter += 1;
  const className = (overrides && overrides.className) || `Staff Signup Class ${classCounter}`;
  await request(app)
    .post('/admin/class-schedule/classes/new')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({
      day: 'monday',
      className,
      hourPosition: '1',
      room: 'Room A',
      color: '#EE9A4D',
      startTime: '9:00 AM',
      endTime: '9:45 AM',
      _csrf: admin.csrfToken,
      ...overrides,
    });
  const cls = await db.prepare('SELECT * FROM classes WHERE class_name = ?').get(className);
  await db.prepare('UPDATE classes SET registration_open = 1 WHERE id = ?').run(cls.id);
  return db.prepare('SELECT * FROM classes WHERE id = ?').get(cls.id);
}

let familyCounter = 0;
async function createParentWithChild() {
  familyCounter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Staff Signup Family ${familyCounter}`)).lastInsertRowid;
  const parentCode = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Staff Signup Parent ${familyCounter}`, parentCode, parentCode, familyId);
  const childCode = await generateMemberCode();
  const childInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES (?, ?, ?, 'student', ?, 1)")
    .run(`Staff Signup Child ${familyCounter}`, childCode, childCode, familyId);
  const email = `staff-signup-parent${familyCounter}@example.com`;
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(parentInfo.lastInsertRowid, email, hashPassword('testpassword123'));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const homePage = await request(app).get('/parent').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(homePage.text), childId: childInfo.lastInsertRowid, memberId: parentInfo.lastInsertRowid };
}

test('Parent Portal class fragment offers Register as Teacher/Assistant buttons posting to /parent/classes/:id/join', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin);
  const parent = await createParentWithChild();

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  assert.match(fragment.text, new RegExp(`<form method="POST" action="/parent/classes/${cls.id}/join"[^>]*>\\s*<input type="hidden" name="role" value="teacher"`));
  assert.match(fragment.text, new RegExp(`<form method="POST" action="/parent/classes/${cls.id}/join"[^>]*>\\s*<input type="hidden" name="role" value="assistant"`));
  assert.match(fragment.text, />Register as Teacher</);
  assert.match(fragment.text, />Register as Assistant</);
});

test('A parent can register themselves as an assistant directly from Parent Portal, with no separate Co-op Teacher Portal role', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Self Signup Assistant Class' });
  const parent = await createParentWithChild();

  const res = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(res.headers.location), /notice=Signed up as assistant/);

  const staffRow = await db.prepare('SELECT * FROM class_staff WHERE class_id = ? AND member_id = ?').get(cls.id, parent.memberId);
  assert.ok(staffRow, 'expected a class_staff row for the parent themselves, not a child');
  assert.equal(staffRow.role, 'assistant');
});

test('Once self-registered, the fragment shows the member\'s own name + role badge + a Withdraw button instead of the registration buttons', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Already Staffed Class' });
  const parent = await createParentWithChild();

  await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  const parentMember = await db.prepare('SELECT name FROM members WHERE id = ?').get(parent.memberId);
  assert.match(fragment.text, new RegExp(`<span class="parent-class-child-name-text">${parentMember.name}</span>`));
  assert.match(fragment.text, />Teacher<\/span>/);
  assert.match(fragment.text, new RegExp(`action="/parent/classes/${cls.id}/leave"`));
  assert.match(fragment.text, />Withdraw</);
  // The h4 heading itself always reads "Register as Teacher/Assistant" -
  // these check for the actual BUTTON text (anchored with a trailing
  // "<"), which must be gone once already staffed.
  assert.doesNotMatch(fragment.text, />Register as Teacher</);
  assert.doesNotMatch(fragment.text, />Register as Assistant</);
});

test('A real request: "there needs to also be a withdraw button for the teacher assistant" - POST /classes/:id/leave removes the self-signup and the Register buttons come back', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Withdraw Staff Class' });
  const parent = await createParentWithChild();

  await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });

  const leave = await request(app)
    .post(`/parent/classes/${cls.id}/leave`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(leave.headers.location), /notice=/);

  const staffRow = await db.prepare('SELECT * FROM class_staff WHERE class_id = ? AND member_id = ?').get(cls.id, parent.memberId);
  assert.equal(staffRow, undefined, 'the class_staff row should be gone');

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  assert.match(fragment.text, />Register as Assistant</);
  assert.doesNotMatch(fragment.text, new RegExp(`action="/parent/classes/${cls.id}/leave"`));
});

test('Leaving a class you were never staffed on is rejected', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Never Staffed Class' });
  const parent = await createParentWithChild();

  const leave = await request(app)
    .post(`/parent/classes/${cls.id}/leave`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(leave.headers.location), /You are not signed up for that class/);
});

test('Registering twice for the same class is rejected', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Double Signup Class' });
  const parent = await createParentWithChild();

  await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  const second = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(second.headers.location), /already staffed/);
});

test('Once assistant_slots is full, the Register as Assistant button disappears for other parents but Teacher stays available', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Full Assistant Slots Class', assistantSlots: '1' });
  const firstParent = await createParentWithChild();
  await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', firstParent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: firstParent.memberId, day: 'monday', _csrf: firstParent.csrfToken });

  const secondParent = await createParentWithChild();
  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', secondParent.cookie);
  assert.doesNotMatch(fragment.text, /Register as Assistant/);
  assert.match(fragment.text, /Register as Teacher/);

  const blocked = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', secondParent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: secondParent.memberId, day: 'monday', _csrf: secondParent.csrfToken });
  assert.match(decodeURIComponent(blocked.headers.location), /already has its full 1 assistant/);
});

// A real request: "if a class settings has 0 selected for class
// assistants needed... it won't allow parents to register" - confirmed
// 0 is meant to keep blocking sign-ups (same as any other real cap), but
// "already has its full 0 assistant(s)" reads like a bug rather than the
// intentional "this class isn't taking any" - this covers the clearer,
// 0-specific message instead.
test('# of Class Assistants/Teachers Needed set to 0 still blocks sign-up, with a message that does not read like a glitch', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Zero Assistants Needed Class', assistantSlots: '0', teacherSlots: '0' });
  const parent = await createParentWithChild();

  const blockedAssistant = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(blockedAssistant.headers.location), /isn't accepting any assistants/);
  assert.doesNotMatch(decodeURIComponent(blockedAssistant.headers.location), /already has its full/);

  const blockedTeacher = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(blockedTeacher.headers.location), /isn't accepting any teachers/);
});

test('A registration window scoped to only "parent_register_student" does not block a parent self-registering as teacher/assistant', async () => {
  await db.prepare('DELETE FROM registration_windows').run();
  const { createWindow } = require('../utils/registrationWindows');
  await createWindow({ label: 'Student Registration Only', opensAt: '2020-01-01 00:00:00', closesAt: null, actionTypes: ['parent_register_student'] });

  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Window Independence Class' });
  const parent = await createParentWithChild();

  const res = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(res.headers.location), /notice=/);
  await db.prepare('DELETE FROM registration_windows').run();
});

// Coverage for the follow-up real request: "under the section for
// registering teacher or class assistant it should list all parent names
// in that family and any students 15 years old or older as eligible to
// register for teacher or class assistant positions" - self-signup used
// to implicitly mean only the logged-in account's own member; now every
// parent plus every 15+ student in the family can be listed and
// registered, the same way "Register your children" already lists every
// child instead of assuming one specific student.
async function createFamilyWithEligibleMembers() {
  familyCounter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Staff Eligible Family ${familyCounter}`)).lastInsertRowid;
  const parent1Code = await generateMemberCode();
  const parent1Info = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Eligible Parent One ${familyCounter}`, parent1Code, parent1Code, familyId);
  const parent2Code = await generateMemberCode();
  const parent2Info = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 0, 1)")
    .run(`Eligible Parent Two ${familyCounter}`, parent2Code, parent2Code, familyId);
  const teenBirthday = `${new Date().getFullYear() - 16}-01-01`;
  const teenCode = await generateMemberCode();
  const teenInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active, birthday) VALUES (?, ?, ?, 'student', ?, 1, ?)")
    .run(`Eligible Teen ${familyCounter}`, teenCode, teenCode, familyId, teenBirthday);
  const youngBirthday = `${new Date().getFullYear() - 10}-01-01`;
  const youngCode = await generateMemberCode();
  const youngInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active, birthday) VALUES (?, ?, ?, 'student', ?, 1, ?)")
    .run(`Ineligible Young Child ${familyCounter}`, youngCode, youngCode, familyId, youngBirthday);

  const email = `staff-eligible-parent${familyCounter}@example.com`;
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(parent1Info.lastInsertRowid, email, hashPassword('testpassword123'));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const homePage = await request(app).get('/parent').set('Cookie', cookie);
  return {
    cookie,
    csrfToken: extractCsrf(homePage.text),
    parent1Id: parent1Info.lastInsertRowid,
    parent2Id: parent2Info.lastInsertRowid,
    teenId: teenInfo.lastInsertRowid,
    youngId: youngInfo.lastInsertRowid,
  };
}

test('The Register as Teacher/Assistant section lists every parent and every 15+ student in the family, but not a younger child', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Family Eligibility Class' });
  const family = await createFamilyWithEligibleMembers();

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', family.cookie);
  const parent1 = await db.prepare('SELECT name FROM members WHERE id = ?').get(family.parent1Id);
  const parent2 = await db.prepare('SELECT name FROM members WHERE id = ?').get(family.parent2Id);
  const teen = await db.prepare('SELECT name FROM members WHERE id = ?').get(family.teenId);
  const young = await db.prepare('SELECT name FROM members WHERE id = ?').get(family.youngId);

  // The younger child correctly still appears in "Register your children"
  // above (they're a valid student to register for the class itself) -
  // scope the under-15 exclusion check to just the Teacher/Assistant
  // section, not the whole fragment.
  const staffSectionStart = fragment.text.indexOf('Register as Teacher/Assistant');
  assert.ok(staffSectionStart > -1, 'expected a Register as Teacher/Assistant section');
  const staffSection = fragment.text.slice(staffSectionStart);

  assert.match(staffSection, new RegExp(parent1.name));
  assert.match(staffSection, new RegExp(parent2.name));
  assert.match(staffSection, new RegExp(teen.name));
  assert.doesNotMatch(staffSection, new RegExp(young.name));
});

test('A parent can register ANOTHER eligible family member (a second parent, or a 15+ student) as teacher/assistant, not just themselves', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Register Another Family Member Class' });
  const family = await createFamilyWithEligibleMembers();

  const res = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', family.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: family.parent2Id, day: 'monday', _csrf: family.csrfToken });
  assert.match(decodeURIComponent(res.headers.location), /notice=Signed up as teacher/);
  const parent2Staff = await db.prepare('SELECT * FROM class_staff WHERE class_id = ? AND member_id = ?').get(cls.id, family.parent2Id);
  assert.ok(parent2Staff, 'expected a class_staff row for the OTHER parent, registered by the logged-in parent');
  assert.equal(parent2Staff.role, 'teacher');

  const teenRes = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', family.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: family.teenId, day: 'monday', _csrf: family.csrfToken });
  assert.match(decodeURIComponent(teenRes.headers.location), /notice=Signed up as assistant/);
  const teenStaff = await db.prepare('SELECT * FROM class_staff WHERE class_id = ? AND member_id = ?').get(cls.id, family.teenId);
  assert.ok(teenStaff, 'expected a class_staff row for the 15+ student');
  assert.equal(teenStaff.role, 'assistant');
});

test('A parent cannot register a child under 15, or a member of a DIFFERENT family, as teacher/assistant', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Family Boundary Class' });
  const family = await createFamilyWithEligibleMembers();
  const otherFamily = await createFamilyWithEligibleMembers();

  const underage = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', family.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: family.youngId, day: 'monday', _csrf: family.csrfToken });
  assert.match(decodeURIComponent(underage.headers.location), /You can only register eligible members of your own family/);

  const crossFamily = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', family.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: otherFamily.parent1Id, day: 'monday', _csrf: family.csrfToken });
  assert.match(decodeURIComponent(crossFamily.headers.location), /You can only register eligible members of your own family/);

  const noStaffRows = await db.prepare('SELECT COUNT(*) AS c FROM class_staff WHERE class_id = ?').get(cls.id);
  assert.equal(noStaffRows.c, 0);
});

// A real bug report: "it's not showing parent names to register as
// teacher or assistant" - traced to staffEligibleFamilyMembers requiring
// the account's own member to have a family_id set, when members.
// family_id is nullable and gets cleared (ON DELETE SET NULL) if the
// family row it pointed at is ever deleted or merged away, without
// touching the member's own active status or portal account. A parent
// with no children (the only prior caller of parentsForAccount/
// childrenForAccount, both of which also bail out to [] on no family_id)
// who got orphaned that way saw NOBODY listed, not even themselves -
// even though self-signup never needed a family_id at all before this
// feature existed.
async function createParentWithNoFamily() {
  familyCounter += 1;
  const code = await generateMemberCode();
  const memberInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', NULL, 1, 1)")
    .run(`Orphaned Parent ${familyCounter}`, code, code);
  const email = `orphaned-parent${familyCounter}@example.com`;
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(memberInfo.lastInsertRowid, email, hashPassword('testpassword123'));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const homePage = await request(app).get('/parent').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(homePage.text), memberId: memberInfo.lastInsertRowid };
}

test('A parent with no family_id (orphaned by a deleted/merged family) still sees themselves in the Register as Teacher/Assistant section and can self-register', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Orphaned Parent Class' });
  const parent = await createParentWithNoFamily();

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  assert.equal(fragment.status, 200);
  const parentMember = await db.prepare('SELECT name FROM members WHERE id = ?').get(parent.memberId);
  assert.match(fragment.text, new RegExp(`<span class="parent-class-child-name-text">${parentMember.name}</span>`));
  assert.doesNotMatch(fragment.text, /No eligible family members/);

  const joined = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', parent.cookie)
    .type('form')
    .send({ role: 'teacher', memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent(joined.headers.location), /notice=Signed up as teacher/);
});

// A real request: "if a parent is an admin it should still show them as
// a possible parent to signup for teaching and assisting in a class" -
// member_type IN ('parent', 'admin') is the established convention
// everywhere else this app treats "parent" and "admin" as the same kind
// of adult (utils/members.js's own parentsAndAdmins, absence lookups,
// orientation, schedule cards, event visibility...); staffEligibleFamilyMembers
// and parentsForAccount were the two places still checking member_type
// = 'parent' alone, silently dropping an admin-type member who is also
// a parent. The member_type column (not the account's own portal role -
// an admin member can still log in to Parent Portal with a 'parent' role)
// is what this checks.
async function createAdminParentWithChild() {
  familyCounter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Admin Parent Family ${familyCounter}`)).lastInsertRowid;
  const parentCode = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'admin', ?, 1, 1)")
    .run(`Admin Parent ${familyCounter}`, parentCode, parentCode, familyId);
  const childCode = await generateMemberCode();
  const childInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES (?, ?, ?, 'student', ?, 1)")
    .run(`Admin Parent Child ${familyCounter}`, childCode, childCode, familyId);
  const email = `admin-parent${familyCounter}@example.com`;
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(parentInfo.lastInsertRowid, email, hashPassword('testpassword123'));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const homePage = await request(app).get('/parent').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(homePage.text), memberId: parentInfo.lastInsertRowid, childId: childInfo.lastInsertRowid };
}

test('An admin-type member who is also a parent still shows up as eligible to register as teacher/assistant, and can self-register', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Admin Parent Signup Class' });
  const adminParent = await createAdminParentWithChild();

  const fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', adminParent.cookie);
  assert.equal(fragment.status, 200);
  const staffSectionStart = fragment.text.indexOf('Register as Teacher/Assistant');
  assert.ok(staffSectionStart > -1);
  const staffSection = fragment.text.slice(staffSectionStart);
  const adminParentMember = await db.prepare('SELECT name FROM members WHERE id = ?').get(adminParent.memberId);
  assert.match(staffSection, new RegExp(adminParentMember.name));

  const joined = await request(app)
    .post(`/parent/classes/${cls.id}/join`)
    .set('Cookie', adminParent.cookie)
    .type('form')
    .send({ role: 'assistant', memberId: adminParent.memberId, day: 'monday', _csrf: adminParent.csrfToken });
  assert.match(decodeURIComponent(joined.headers.location), /notice=Signed up as assistant/);
});

// A real request: "If a class has 0 set for teachers or assistants, it
// will not show a section for signup for teachers and assistants at the
// bottom and it will not show parents as ineligible. Next to student
// names if registration is not open for them yet but it is scheduled it
// will say scheduled to open and the date. Not eligible is for when they
// aren't the right age/grade etc."
test('0 teacher and 0 assistant positions hides the Teacher/Assistant section; scheduled windows and wrong grade get their own labels', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'No Staff Positions Class' });
  await db.prepare("UPDATE classes SET teacher_slots = 0, assistant_slots = 0, lock_by_grade = 1, age_group = '5' WHERE id = ?").run(cls.id);
  const parent = await createParentWithChild();
  await db.prepare("UPDATE members SET grade_level = '2' WHERE id = ?").run(parent.childId);

  let fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  assert.equal(fragment.status, 200);
  assert.doesNotMatch(fragment.text, /Register as Teacher\/Assistant/);
  // "it shouldn't show up in the description either" - no Assistants 0 / 0 line.
  assert.doesNotMatch(fragment.text, /class-view-info-label">Assistants</);
  // The wrong-grade child is listed, marked Not Eligible.
  assert.match(fragment.text, /Staff Signup Child \d+<\/span><\/span><button type="button" class="parent-class-not-eligible-btn parent-class-child-trailing" disabled>Not Eligible</);

  // Right grade, but the registration window opens later.
  await db.prepare("UPDATE members SET grade_level = '5' WHERE id = ?").run(parent.childId);
  const windowId = (await db.prepare("INSERT INTO registration_windows (label, opens_at, open_for_parent_register_student) VALUES ('Later', '2099-01-05 08:00:00', true) RETURNING id").get()).id;
  try {
    fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
    assert.match(fragment.text, />Scheduled to open 1-5-2099</);
    assert.doesNotMatch(fragment.text, />Not Eligible</);
  } finally {
    await db.prepare('DELETE FROM registration_windows WHERE id = ?').run(windowId);
  }
  fragment = await request(app).get(`/parent/classes/${cls.id}/fragment?day=monday`).set('Cookie', parent.cookie);
  assert.match(fragment.text, /data-register-form/);
});

// A real request: "Members can only sign up for X amount of teaching
// positions, members can only signup for x amount of class assistant
// positions. Only admin can sign a member up for more. Have the option
// to choose if a class is a class or club. Then add in the settings,
// members can only signup for x amount of clubs."
test('Class Settings signup limits: teaching positions and clubs cap self-signup, admins are not limited', async () => {
  const admin = await loginAsAdmin();
  const saved = await request(app).post('/admin/schedule/class-settings').set('Cookie', admin.cookie).type('form')
    .send({ _csrf: admin.csrfToken, cancellationPolicy: 'through_end', maxTeachingPositions: '1', maxAssistantPositions: '', maxClubs: '1', autoCreditOnParentOrSystemRemoval: '1' });
  assert.equal(saved.status, 302);
  const settingsPage = await request(app).get('/admin/schedule?tab=settings&settingsTab=general').set('Cookie', admin.cookie);
  assert.match(settingsPage.text, /name="maxTeachingPositions"[^>]*value="1"/);
  assert.match(settingsPage.text, /name="maxClubs"[^>]*value="1"/);
  try {
    const parent = await createParentWithChild();
    // Each in its own hour - one class per time slot per member.
    const first = await createClass(admin, { className: 'Limit Class A', hourPosition: '1' });
    const second = await createClass(admin, { className: 'Limit Class B', hourPosition: '2' });
    const join = (cls, role) => request(app).post(`/parent/classes/${cls.id}/join`).set('Cookie', parent.cookie).type('form').send({ role, memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
    await join(first, 'teacher');
    const blocked = await join(second, 'teacher');
    assert.match(decodeURIComponent(blocked.headers.location), /1 teaching position per semester/);
    assert.equal(await db.prepare('SELECT 1 FROM class_staff WHERE class_id = ? AND member_id = ?').get(second.id, parent.memberId), undefined);
    const fragment = await request(app).get(`/parent/classes/${second.id}/fragment?day=monday`).set('Cookie', parent.cookie);
    assert.doesNotMatch(fragment.text, /value="teacher"/);
    assert.match(fragment.text, />Register as Assistant</);
    // Assistant has no limit.
    assert.match(decodeURIComponent((await join(second, 'assistant')).headers.location), /Signed up as assistant/);

    // Clubs: Type dropdown on Create Class; one club per student.
    const clubA = await createClass(admin, { className: 'Chess Club', classKind: 'club', hourPosition: '3' });
    const clubB = await createClass(admin, { className: 'Lego Club', classKind: 'club', hourPosition: '4' });
    assert.equal(clubA.class_kind, 'club');
    const register = (cls) => request(app).post(`/parent/classes/${cls.id}/register`).set('Cookie', parent.cookie).type('form').send({ studentId: parent.childId, day: 'monday', _csrf: parent.csrfToken });
    await register(clubA);
    assert.ok(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(clubA.id, parent.childId));
    const clubFragment = await request(app).get(`/parent/classes/${clubB.id}/fragment?day=monday`).set('Cookie', parent.cookie);
    assert.match(clubFragment.text, />Club Limit Reached</);
    await register(clubB);
    assert.equal(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(clubB.id, parent.childId), undefined);
    // A regular class doesn't count toward the club limit.
    const regular = await createClass(admin, { className: 'Limit Regular Class', hourPosition: '2' });
    await register(regular);
    assert.ok(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(regular.id, parent.childId));
    // An admin can still add the student to a second club.
    const { adminAddStudentToClass } = require('../utils/classRegistration');
    const adminAccount = await db.prepare("SELECT id FROM member_accounts WHERE email = 'mainadmin@coop.local'").get();
    await adminAddStudentToClass(clubB.id, parent.childId, adminAccount.id);
    assert.ok(await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(clubB.id, parent.childId));
  } finally {
    await request(app).post('/admin/schedule/class-settings').set('Cookie', admin.cookie).type('form')
      .send({ _csrf: admin.csrfToken, cancellationPolicy: 'through_end', maxTeachingPositions: '', maxAssistantPositions: '', maxClubs: '', autoCreditOnParentOrSystemRemoval: '1' });
  }
});

// Real requests: "Class registration log should also track teacher and
// assistant signups" then "Let's seperate the pages. One for student class
// registration log and a teacher/assistant registration log".
test('Teacher/Assistant Registration Log lists self signups, withdrawals and admin adds; the student log does not', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Staff Log Class' });
  const parent = await createParentWithChild();
  const send = (action, body) => request(app).post(`/parent/classes/${cls.id}/${action}`).set('Cookie', parent.cookie).type('form').send({ memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken, ...body });
  await send('join', { role: 'assistant' });
  await send('leave', {});

  const other = await createParentWithChild();
  await require('../utils/classSchedule').addStaff(cls.id, other.memberId, 'teacher');

  const log = await db.prepare('SELECT member_id, role, action, source FROM class_staff_signup_log WHERE class_id = ? ORDER BY id').all(cls.id);
  assert.deepEqual(log.map((r) => [Number(r.member_id), r.role, r.action, r.source]), [
    [Number(parent.memberId), 'assistant', 'signed_up', 'self'],
    [Number(parent.memberId), 'assistant', 'withdrew', 'self'],
    [Number(other.memberId), 'teacher', 'signed_up', 'admin'],
  ]);

  const page = await request(app).get('/admin/schedule?tab=staffregistrationlog&q=Staff%20Log%20Class').set('Cookie', admin.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1 class="crl-title">Teacher\/Assistant Registration Log<\/h1>/);
  assert.match(page.text, /href="\/admin\/schedule\?tab=staffregistrationlog"/, 'its own Classes subpage in the menu');
  // "If there are two entries for a class, registered and withdraw they
  // should be on the same row" - one row, both dates.
  assert.doesNotMatch(page.text, /crl-status-staff-assistant"/);
  assert.match(page.text, /crl-status-staff-withdrew">[\s\S]*?Assistant Withdrew[\s\S]*?<ul class="crl-events"><li class=""><span class="crl-event-label">Signed up<\/span>[\s\S]*?<span class="crl-event-label">Withdrew<\/span>/);
  assert.match(page.text, /crl-status-staff-teacher">[\s\S]*?Teacher\s*<\/span>\s*<span class="crl-source">Added by admin<\/span>/);
  assert.match(page.text, /Teacher Signups<\/span><strong>1</);
  assert.match(page.text, /Assistant Signups<\/span><strong>1</);
  assert.match(page.text, /Withdrew<\/span><strong>1</);

  const studentLog = await request(app).get('/admin/schedule?tab=classregistrationlog').set('Cookie', admin.cookie);
  assert.doesNotMatch(studentLog.text, /Staff Log Class/);

  const csv = await request(app).get('/admin/schedule/staffregistrationlog/export.csv').set('Cookie', admin.cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Staff Log Class/);
  assert.match(csv.text, /Withdrew/);
});

// A real follow-up: "Nothing is showing on the teacher/assistant log" -
// teachers/assistants already signed up before the log existed get one
// entry each, once.
test('Teachers/assistants signed up before the log existed show up once, with no extra marking', async () => {
  const admin = await loginAsAdmin();
  const cls = await createClass(admin, { className: 'Pre-Log Staff Class' });
  const parent = await createParentWithChild();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(cls.id, parent.memberId);
  const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261231790000_class_staff_signup_log.sql'), 'utf8');
  // Run it twice, one statement at a time (comments stripped).
  const statements = migration.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < 2; i++) for (const sql of statements) await db.prepare(sql).run();
  const rows = await db.prepare('SELECT role, action, source FROM class_staff_signup_log WHERE class_id = ?').all(cls.id);
  assert.deepEqual(rows.map((r) => [r.role, r.action, r.source]), [['teacher', 'signed_up', 'existing']]);

  const page = await request(app).get('/admin/schedule?tab=staffregistrationlog&q=Pre-Log').set('Cookie', admin.cookie);
  assert.match(page.text, /Pre-Log Staff Class/);
  // Shown like any other signup - no extra marking.
  assert.doesNotMatch(page.text, /crl-source/);
});

// A real request: "system should not allow each individual member to
// signuo for more than one class in a time column".
test('a member cannot sign up for two classes in the same time column', async () => {
  const admin = await loginAsAdmin();
  const a = await createClass(admin, { className: 'Same Hour A', hourPosition: '3' });
  const b = await createClass(admin, { className: 'Same Hour B', hourPosition: '3' });
  const c = await createClass(admin, { className: 'Other Hour C', hourPosition: '4' });
  const parent = await createParentWithChild();
  const join = (cls, role) => request(app).post(`/parent/classes/${cls.id}/join`).set('Cookie', parent.cookie).type('form').send({ role, memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent((await join(a, 'teacher')).headers.location), /Signed up as teacher/);
  // "it will give them a pop up warning. You cannot register for this
  // class because you are already signed up for a class this hour."
  const blocked = decodeURIComponent((await join(b, 'assistant')).headers.location);
  assert.match(blocked, /popup=1&error=You cannot register for this class because you are already signed up for a class this hour\./);
  assert.equal(await db.prepare('SELECT 1 FROM class_staff WHERE class_id = ? AND member_id = ?').get(b.id, parent.memberId), undefined);
  assert.match(decodeURIComponent((await join(c, 'assistant')).headers.location), /Signed up as assistant/);
  // After withdrawing, the time slot is free again.
  await request(app).post(`/parent/classes/${a.id}/leave`).set('Cookie', parent.cookie).type('form').send({ memberId: parent.memberId, day: 'monday', _csrf: parent.csrfToken });
  assert.match(decodeURIComponent((await join(b, 'assistant')).headers.location), /Signed up as assistant/);

  // A student too.
  const { registerForClass } = require('../utils/classRegistration');
  const roles = [{ key: 'parent' }];
  const first = await registerForClass({ classId: a.id, studentId: parent.childId, accountId: (await db.prepare('SELECT MIN(id) AS id FROM member_accounts').get()).id, portalRoles: roles, registrantType: 'parent' });
  assert.equal(first.ok, true, first.error);
  const second = await registerForClass({ classId: b.id, studentId: parent.childId, accountId: (await db.prepare('SELECT MIN(id) AS id FROM member_accounts').get()).id, portalRoles: roles, registrantType: 'parent' });
  assert.equal(second.ok, false);
  assert.equal(second.code, 'time_conflict');
  assert.match(second.error, /^You cannot register for this class because .+ is already signed up for a class this hour\.$/);
  // The parent page's own fetch() gets the message for its popup.
  const viaFetch = await request(app).post(`/parent/classes/${b.id}/register`).set('Cookie', parent.cookie).set('X-Requested-With', 'fetch').type('form').send({ studentId: parent.childId, day: 'monday', _csrf: parent.csrfToken });
  assert.equal(viaFetch.status, 400);
  assert.match(viaFetch.body.error, /already signed up for a class this hour/);
  const page = await request(app).get('/parent/classes?day=monday&popup=1&error=x').set('Cookie', parent.cookie);
  assert.match(page.text, /<script src="\/js\/popup-error\.js(?:\?v=[0-9a-f]+)?"><\/script>/);
});
