// Route-level coverage for Forums (Community & Commerce track, item 6).
// See utils/forums.js's own comments and supabase/migrations/
// 20260825060000_forums.sql for the design this exercises: general vs.
// private class-scoped categories, moderation gated by the
// manage_forum permission (grantable to any role, not just main_admin),
// and server-side HTML sanitization of post bodies.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `forums-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `forums-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword123';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { generateMemberCode } = require('../utils/members');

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

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text) };
}

// A dedicated, throwaway role holding manage_forum - granted to
// individual accounts ALONGSIDE their own 'parent' role, never onto the
// shared 'parent' role itself. The 5 system roles from db/bootstrapPg.js
// are shared by every account created in this file, so mutating one
// directly (e.g. granting manage_forum to 'parent') would leak forum-
// moderation rights onto every other parent account this file creates,
// including ones other tests rely on staying an ordinary, non-moderator
// member. Created once and memoized.
let moderatorRoleId = null;
async function getModeratorRoleId() {
  if (moderatorRoleId) return moderatorRoleId;
  const roleInfo = await db.prepare("INSERT INTO roles (key, label, description, is_system) VALUES ('test_forum_moderator', 'Test Forum Moderator', 'Test-only role granting manage_forum.', 0)").run();
  moderatorRoleId = roleInfo.lastInsertRowid;
  const perm = await db.prepare("SELECT id FROM permissions WHERE key = 'manage_forum'").get();
  await db.prepare('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)').run(moderatorRoleId, perm.id);
  return moderatorRoleId;
}

let familyCounter = 0;
async function createParentAccount({ grantForumModeration = false } = {}) {
  familyCounter += 1;
  const familyName = `Test Family ${familyCounter}`;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(familyName)).lastInsertRowid;
  const code = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Parent ${familyCounter}`, code, code, familyId);
  const email = `parent${familyCounter}@example.com`;
  const password = 'testpassword123';
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(parentInfo.lastInsertRowid, email, hashPassword(password));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  if (grantForumModeration) {
    const roleId = await getModeratorRoleId();
    await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, roleId);
  }

  const loginRes = await request(app).post('/login').type('form').send({ email, password, next: '/forums' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/forums').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text), memberId: parentInfo.lastInsertRowid, familyId };
}

async function createGeneralCategory(admin) {
  const res = await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name: 'General Chat', scope: 'general', _csrf: admin.csrfToken });
  assert.equal(res.status, 302);
  const row = await db.prepare("SELECT id FROM forum_categories WHERE name = 'General Chat'").get();
  return row.id;
}

test('forums require sign-in - no public browsing', async () => {
  const res = await request(app).get('/forums');
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /^\/login\?next=/);
});

test('a signed-in member can start a thread in a general category and another member can reply', async () => {
  const admin = await loginAsMainAdmin();
  const categoryId = await createGeneralCategory(admin);

  const author = await createParentAccount();
  const createRes = await request(app)
    .post(`/forums/${categoryId}/threads`)
    .set('Cookie', author.cookie)
    .type('form')
    .send({ title: 'Hello everyone', body: '<p>First post</p>', _csrf: author.csrfToken });
  const threadMatch = /\/forums\/threads\/(\d+)/.exec(createRes.headers.location);
  assert.ok(threadMatch, 'expected a redirect to the new thread');
  const threadId = threadMatch[1];

  const replier = await createParentAccount();
  const replyRes = await request(app)
    .post(`/forums/threads/${threadId}/posts`)
    .set('Cookie', replier.cookie)
    .type('form')
    .send({ body: '<p>Welcome!</p>', _csrf: replier.csrfToken });
  assert.equal(replyRes.status, 302);

  const view = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', author.cookie);
  assert.match(view.text, /First post/);
  assert.match(view.text, /Welcome!/);
});

test('post bodies are sanitized server-side - a script tag never reaches the page', async () => {
  const admin = await loginAsMainAdmin();
  const categoryId = await createGeneralCategory(admin);
  const author = await createParentAccount();

  const createRes = await request(app)
    .post(`/forums/${categoryId}/threads`)
    .set('Cookie', author.cookie)
    .type('form')
    .send({ title: 'XSS attempt', body: '<p>Hi<script>alert(1)</script></p><img src=x onerror=alert(2)>', _csrf: author.csrfToken });
  const threadId = /\/forums\/threads\/(\d+)/.exec(createRes.headers.location)[1];

  const stored = await db.prepare('SELECT body_html FROM forum_posts WHERE thread_id = ?').get(threadId);
  assert.doesNotMatch(stored.body_html, /<script/i);
  assert.doesNotMatch(stored.body_html, /onerror/i);
  assert.match(stored.body_html, /Hi/);
});

test('a private class forum is only visible to that class\'s staff/enrolled students/their parents', async () => {
  const admin = await loginAsMainAdmin();
  const classInfo = await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, 'Art Studio')").run();
  const classId = classInfo.lastInsertRowid;

  const enrolledParent = await createParentAccount();
  const studentCode = await generateMemberCode();
  const studentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES ('Art Student', ?, ?, 'student', ?, 1)")
    .run(studentCode, studentCode, enrolledParent.familyId);
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, studentInfo.lastInsertRowid);

  const outsiderParent = await createParentAccount();

  const catRes = await request(app)
    .post('/main-admin/forums')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ name: 'Art Studio Forum', scope: 'class', classId: String(classId), _csrf: admin.csrfToken });
  assert.equal(catRes.status, 302);
  const category = await db.prepare("SELECT id FROM forum_categories WHERE name = 'Art Studio Forum'").get();

  const outsiderView = await request(app).get(`/forums/${category.id}`).set('Cookie', outsiderParent.cookie);
  assert.equal(outsiderView.status, 403);

  const enrolledView = await request(app).get(`/forums/${category.id}`).set('Cookie', enrolledParent.cookie);
  assert.equal(enrolledView.status, 200);
});

test('manage_forum lets a non-main_admin role moderate, and removal shows up for other viewers', async () => {
  const admin = await loginAsMainAdmin();
  const categoryId = await createGeneralCategory(admin);

  const author = await createParentAccount();
  const createRes = await request(app)
    .post(`/forums/${categoryId}/threads`)
    .set('Cookie', author.cookie)
    .type('form')
    .send({ title: 'Needs moderation', body: '<p>Some content</p>', _csrf: author.csrfToken });
  const threadId = /\/forums\/threads\/(\d+)/.exec(createRes.headers.location)[1];
  const post = await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ?').get(threadId);

  const nonModerator = await createParentAccount();
  const denied = await request(app).post(`/forums/threads/${threadId}/posts/${post.id}/remove`).set('Cookie', nonModerator.cookie).type('form').send({ _csrf: nonModerator.csrfToken });
  assert.equal(denied.status, 403);

  const moderatorParent = await createParentAccount({ grantForumModeration: true });
  const removed = await request(app).post(`/forums/threads/${threadId}/posts/${post.id}/remove`).set('Cookie', moderatorParent.cookie).type('form').send({ _csrf: moderatorParent.csrfToken });
  assert.equal(removed.status, 302);

  const view = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', author.cookie);
  assert.doesNotMatch(view.text, /Some content/);
  // A later real request: a trashed message disappears for members.
  assert.doesNotMatch(view.text, /removed by a moderator/);

  const logEntry = await db.prepare("SELECT * FROM forum_moderation_actions WHERE action = 'remove' AND target_id = ?").get(post.id);
  assert.ok(logEntry, 'expected a moderation log entry for the removal');
});

test('a locked thread rejects a reply from a non-moderator but allows one from a moderator', async () => {
  const admin = await loginAsMainAdmin();
  const categoryId = await createGeneralCategory(admin);
  const author = await createParentAccount();
  const createRes = await request(app)
    .post(`/forums/${categoryId}/threads`)
    .set('Cookie', author.cookie)
    .type('form')
    .send({ title: 'Will be locked', body: '<p>Original</p>', _csrf: author.csrfToken });
  const threadId = /\/forums\/threads\/(\d+)/.exec(createRes.headers.location)[1];

  const moderatorParent = await createParentAccount({ grantForumModeration: true });
  await request(app).post(`/forums/threads/${threadId}/lock`).set('Cookie', moderatorParent.cookie).type('form').send({ _csrf: moderatorParent.csrfToken });

  const blocked = await request(app)
    .post(`/forums/threads/${threadId}/posts`)
    .set('Cookie', author.cookie)
    .type('form')
    .send({ body: '<p>Trying to reply</p>', _csrf: author.csrfToken });
  assert.match(decodeURIComponent(blocked.headers.location), /locked/);

  const allowed = await request(app)
    .post(`/forums/threads/${threadId}/posts`)
    .set('Cookie', moderatorParent.cookie)
    .type('form')
    .send({ body: '<p>Moderator reply</p>', _csrf: moderatorParent.csrfToken });
  assert.equal(allowed.status, 302);
});

// A real request: "On parent portal pages chats. Parents should have a
// seperated section labeled student chat groups and rooms. Parents should
// have access to view, but not participate in the student chat rooms and
// groups that their student is allowed to be in. Parents should not see a
// student group/room if their child is not the right age or grade."
test('Parents see their child\'s student chats (View Only) in the normal sections, and nothing their child is too young for', async () => {
  const forums = require('../utils/forums');
  const parent = await createParentAccount();
  const code = await generateMemberCode();
  await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, active) VALUES ('Kid Five', ?, ?, 'student', ?, '5th', 1)")
    .run(code, code, parent.familyId);

  const fifth = await forums.createCategory({ name: 'Fifth Grade Room', scope: 'general', isChatRoom: true });
  await db.prepare("UPDATE forum_categories SET lock_by_grade = 1, grade_restriction = '5th' WHERE id = ?").run(fifth);
  const teens = await forums.createCategory({ name: 'Teen Hangout Room', scope: 'general', isChatRoom: true });
  await db.prepare("UPDATE forum_categories SET lock_by_grade = 1, grade_restriction = '9th,10th' WHERE id = ?").run(teens);
  const studentsOnly = await forums.createCategory({ name: 'Student Lounge', scope: 'general' });
  await db.prepare("INSERT INTO forum_category_roles (category_id, role_key) VALUES (?, 'student')").run(studentsOnly);
  const everyone = await forums.createCategory({ name: 'Families Board', scope: 'general' });

  // A later real request removed the separate student section: those
  // chats sit in Group Forums / Live Chat with a View Only badge.
  const list = await request(app).get('/forums').set('Cookie', parent.cookie);
  assert.doesNotMatch(list.text, /Student Chat Groups/);
  const card = (name) => { const i = list.text.indexOf(name); return list.text.slice(i, list.text.indexOf('</div>', i)); };
  assert.match(card('Fifth Grade Room'), /View Only/);
  // A later real request: students only see chats locked to their own
  // grade/age, so a Student-only chat with no grade lock is hidden from
  // them - and from their parents.
  assert.doesNotMatch(list.text, /Student Lounge/);
  assert.doesNotMatch(card('Families Board'), /View Only/);
  assert.doesNotMatch(list.text, /Teen Hangout Room/);
  const live = list.text.slice(list.text.indexOf('>Live Chat<'), list.text.indexOf('>Co-op Class Chat<'));
  assert.match(live, /Fifth Grade Room/);

  // Reading is allowed; posting is not.
  const room = await db.prepare('SELECT room_thread_id FROM forum_categories WHERE id = ?').get(fifth);
  const view = await request(app).get(`/forums/threads/${room.room_thread_id}`).set('Cookie', parent.cookie);
  assert.equal(view.status, 200);
  assert.match(view.text, /View Only/);
  assert.doesNotMatch(view.text, /data-chat-room-form/);
  const post = await request(app).post(`/forums/threads/${room.room_thread_id}/posts`).set('Cookie', parent.cookie).type('form').send({ body: '<p>hi</p>', _csrf: parent.csrfToken });
  assert.equal(post.status, 403);
  const newThread = await request(app).post(`/forums/${studentsOnly}/threads`).set('Cookie', parent.cookie).type('form').send({ title: 'x', body: '<p>x</p>', _csrf: parent.csrfToken });
  assert.equal(newThread.status, 403);
  const teen = await request(app).get(`/forums/${teens}`).set('Cookie', parent.cookie);
  assert.equal(teen.status, 403);
  // An ordinary chat is unchanged.
  const board = await request(app).get(`/forums/${everyone}`).set('Cookie', parent.cookie);
  assert.match(board.text, /\+ New Thread/);
});

// A real request: "Student portals. They should not see any of the group
// forums/chat groups. They should not see live chats that are not for
// their age group. They should only see the live chats and chat groups
// assigned to their age/grade."
test('Student accounts only see group forums and live chats locked to their own grade/age', async () => {
  const forums = require('../utils/forums');
  familyCounter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Student Chat Family ${familyCounter}`)).lastInsertRowid;
  const code = await generateMemberCode();
  const studentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, active) VALUES ('Kid Seven', ?, ?, 'student', ?, '7th', 1)").run(code, code, familyId)).lastInsertRowid;
  const email = `student-chat${familyCounter}@example.com`;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())").run(studentId, email, hashPassword('testpassword123'))).lastInsertRowid;
  const studentRole = await db.prepare("SELECT id FROM roles WHERE key = 'student'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, studentRole.id);
  const cookie = (await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/student' })).headers['set-cookie'];

  const seventh = await forums.createCategory({ name: 'Seventh Grade Live', scope: 'general', isChatRoom: true });
  await db.prepare("UPDATE forum_categories SET lock_by_grade = 1, grade_restriction = '7th' WHERE id = ?").run(seventh);
  const seventhGroup = await forums.createCategory({ name: 'Seventh Grade Group', scope: 'general' });
  await db.prepare("UPDATE forum_categories SET lock_by_grade = 1, grade_restriction = '7th,8th' WHERE id = ?").run(seventhGroup);
  const littles = await forums.createCategory({ name: 'Littles Live Room', scope: 'general', isChatRoom: true });
  await db.prepare("UPDATE forum_categories SET lock_by_grade = 1, grade_restriction = '1st,2nd' WHERE id = ?").run(littles);
  const openBoard = await forums.createCategory({ name: 'Open Co-op Board', scope: 'general' });
  const studentShown = await forums.createCategory({ name: 'Student Shown Room', scope: 'general', isChatRoom: true });
  await db.prepare("INSERT INTO forum_category_roles (category_id, role_key) VALUES (?, 'student')").run(studentShown);

  const list = await request(app).get('/forums?portal=student').set('Cookie', cookie);
  assert.equal(list.status, 200);
  assert.match(list.text, /Seventh Grade Live/);
  assert.match(list.text, /Seventh Grade Group/);
  assert.doesNotMatch(list.text, /Littles Live Room/);
  assert.doesNotMatch(list.text, /Open Co-op Board/);
  assert.doesNotMatch(list.text, /Student Shown Room/);
  assert.equal((await request(app).get(`/forums/${openBoard}?portal=student`).set('Cookie', cookie)).status, 403);
  assert.equal((await request(app).get(`/forums/${littles}?portal=student`).set('Cookie', cookie)).status, 403);
});

// A real request: "On live chat and chat group settings. Be able to check
// box it for parents only. As always parents always includes admin
// parents - admin title does not stop them anywhere from being a parent
// or primary parent."
test('Parents Only chats: every parent (admin parents included) sees them; students do not', async () => {
  const forums = require('../utils/forums');
  const room = await forums.createCategory({ name: 'Parents Lounge Live', scope: 'general', isChatRoom: true });
  await forums.updateCategorySettings(room, { name: 'Parents Lounge Live', allowComments: true, parentsOnly: true });
  const saved = await forums.getCategory(room);
  assert.equal(!!saved.parents_only, true);

  const parent = await createParentAccount();
  assert.match((await request(app).get('/forums').set('Cookie', parent.cookie)).text, /Parents Lounge Live/);

  // A parent who also holds an admin role is still a parent.
  const adminParent = await createParentAccount();
  const acct = await db.prepare('SELECT a.id FROM member_accounts a WHERE a.member_id = ?').get(adminParent.memberId);
  const coopAdmin = await db.prepare("SELECT id FROM roles WHERE key = 'coop_admin'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(acct.id, coopAdmin.id);
  assert.match((await request(app).get('/forums').set('Cookie', adminParent.cookie)).text, /Parents Lounge Live/);

  // A student account doesn't see it, even with no grade lock at all.
  familyCounter += 1;
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Parents Only Family ${familyCounter}`)).lastInsertRowid;
  const code = await generateMemberCode();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, active) VALUES ('PO Kid', ?, ?, 'student', ?, '7th', 1)").run(code, code, fam)).lastInsertRowid;
  const email = `po-kid${familyCounter}@example.com`;
  const kidAcct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())").run(kid, email, hashPassword('testpassword123'))).lastInsertRowid;
  const studentRole = await db.prepare("SELECT id FROM roles WHERE key = 'student'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(kidAcct, studentRole.id);
  const kidCookie = (await request(app).post('/login').type('form').send({ email, password: 'testpassword123' })).headers['set-cookie'];
  assert.doesNotMatch((await request(app).get('/forums?portal=student').set('Cookie', kidCookie)).text, /Parents Lounge Live/);
  assert.equal((await request(app).get(`/forums/${room}?portal=student`).set('Cookie', kidCookie)).status, 403);
});
