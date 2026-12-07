// Coverage for a real request: "Chat tab on parent, and teacher portal should
// have group forum section, live chat section and co-op class chat section...
// The parents of those students can see it as well but not comment. No
// other parents can see it."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `chat-sections-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `chat-sections-test-uploads-${process.pid}`);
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


let n = 0;
async function addAccount(memberId, roleKey) {
  n += 1;
  const email = `sections${n}@example.com`;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())").run(memberId, email, hashPassword('testpassword123'))).lastInsertRowid;
  const role = await db.prepare('SELECT id FROM roles WHERE key = ?').get(roleKey);
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  const cookie = (await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/forums' })).headers['set-cookie'];
  const page = await request(app).get('/forums').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text), memberId };
}
async function addMember(name, type, familyId, grade) {
  const code = await generateMemberCode();
  return (await db.prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, active) VALUES (?, ?, ?, ?, ?, ?, 1)').run(name, code, code, type, familyId, grade || null)).lastInsertRowid;
}
async function addFamily(name) {
  return (await db.prepare('INSERT INTO families (name) VALUES (?)').run(name)).lastInsertRowid;
}
async function createCategory(admin, name, extra) {
  await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name, scope: 'general', ...extra, _csrf: admin.csrfToken });
  return db.prepare('SELECT * FROM forum_categories WHERE name = ?').get(name);
}

test('Chat page has Group Forums, Live Chat and Co-op Class Chat sections', async () => {
  const admin = await loginAsMainAdmin();
  const group = await createCategory(admin, 'Section Group');
  const room = await createCategory(admin, 'Section Room', { isChatRoom: 'on' });
  const fam = await addFamily('Sections Family');
  const parent = await addAccount(await addMember('Sec Parent', 'parent', fam), 'parent');
  for (const portal of ['parent', 'teacher']) {
    const page = await request(app).get(`/forums?portal=${portal}`).set('Cookie', parent.cookie);
    assert.equal(page.status, 200);
    const order = ['Group Forums', 'Live Chat', 'Co-op Class Chat'].map((h) => page.text.indexOf(`<h2>${h}</h2>`));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'three sections in order');
    const forumsSection = page.text.slice(order[0], order[1]);
    const liveSection = page.text.slice(order[1], order[2]);
    assert.ok(forumsSection.includes(`/forums/${group.id}?`) && !forumsSection.includes(`/forums/${room.id}?`));
    assert.ok(liveSection.includes(`/forums/${room.id}?`) && !liveSection.includes(`/forums/${group.id}?`));
    assert.match(page.text.slice(order[2]), /No class chats yet/);
  }
});

test('a grade-locked chat: only students in those grades see and post; their parents read only; other parents and siblings see nothing', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createCategory(admin, 'Tween Room', { isChatRoom: 'on' });
  const save = await request(app).post(`/main-admin/forums/${room.id}/settings`).set('Cookie', admin.cookie).type('form')
    .send({ name: 'Tween Room', allowComments: 'on', lockByGrade: '1', gradeRestriction: ['5th', '6th'], _csrf: admin.csrfToken });
  assert.equal(save.status, 302);
  const saved = await db.prepare('SELECT * FROM forum_categories WHERE id = ?').get(room.id);
  assert.equal(saved.lock_by_grade, 1, 'the Lock to grade level box saves');

  const famA = await addFamily('Grade Family A');
  const student = await addAccount(await addMember('Kid Fifth', 'student', famA, '5th'), 'student');
  const sibling = await addAccount(await addMember('Kid Ninth', 'student', famA, '9th'), 'student');
  const parentA = await addAccount(await addMember('Parent A', 'parent', famA), 'parent');
  const famB = await addFamily('Grade Family B');
  await addMember('Kid Second', 'student', famB, '2nd');
  const parentB = await addAccount(await addMember('Parent B', 'parent', famB), 'parent');
  const thread = `/forums/threads/${saved.room_thread_id}`;

  // The student in 5th grade sees it and can post.
  assert.ok((await request(app).get('/forums?portal=student').set('Cookie', student.cookie)).text.includes('Tween Room'));
  const ok = await request(app).post(`${thread}/posts`).set('Cookie', student.cookie).set('Accept', 'application/json').type('form').send({ body: '<p>hi all</p>', _csrf: student.csrfToken });
  assert.equal(ok.status, 200);

  // Their 9th-grade sibling and a parent of a 2nd grader don't see it.
  for (const viewer of [sibling, parentB]) {
    assert.ok(!(await request(app).get('/forums').set('Cookie', viewer.cookie)).text.includes('Tween Room'));
    assert.equal((await request(app).get(thread).set('Cookie', viewer.cookie)).status, 403);
  }

  // The 5th grader's parent reads along but can't post.
  assert.ok((await request(app).get('/forums?portal=parent').set('Cookie', parentA.cookie)).text.includes('Tween Room'));
  const view = await request(app).get(thread).set('Cookie', parentA.cookie);
  assert.equal(view.status, 200);
  assert.match(view.text, /hi all/);
  assert.match(view.text, /Parents can read along/);
  assert.doesNotMatch(view.text, /data-chat-room-form/);
  const denied = await request(app).post(`${thread}/posts`).set('Cookie', parentA.cookie).set('Accept', 'application/json').type('form').send({ body: '<p>parent here</p>', _csrf: parentA.csrfToken });
  assert.equal(denied.status, 403);
  assert.equal(await db.prepare("SELECT id FROM forum_posts WHERE body_html LIKE '%parent here%'").get(), undefined);

  // Same for a grade-locked group forum: no New Thread for the parent.
  const group = await createCategory(admin, 'Tween Forum');
  await request(app).post(`/main-admin/forums/${group.id}/settings`).set('Cookie', admin.cookie).type('form')
    .send({ name: 'Tween Forum', allowComments: 'on', lockByGrade: '1', gradeRestriction: ['5th'], _csrf: admin.csrfToken });
  const groupPage = await request(app).get(`/forums/${group.id}`).set('Cookie', parentA.cookie);
  assert.equal(groupPage.status, 200);
  assert.doesNotMatch(groupPage.text, /\+ New Thread/);
  const newThread = await request(app).post(`/forums/${group.id}/threads`).set('Cookie', parentA.cookie).type('form').send({ title: 'x', body: '<p>x</p>', _csrf: parentA.csrfToken });
  assert.equal(newThread.status, 403);
  assert.match((await request(app).get(`/forums/${group.id}`).set('Cookie', student.cookie)).text, /\+ New Thread/);
});

test('a chat locked to a family section only shows for members in that section, even when it shows on the Parent portal', async () => {
  const admin = await loginAsMainAdmin();
  const sectionId = (await db.prepare("INSERT INTO sections (name) VALUES ('Teen Co-op')").run()).lastInsertRowid;
  const group = await createCategory(admin, 'Teen Parents Forum');
  const parentRole = 'parent';
  await request(app).post(`/main-admin/forums/${group.id}/settings`).set('Cookie', admin.cookie).type('form')
    .send({ name: 'Teen Parents Forum', allowComments: 'on', sectionIds: String(sectionId), roleKeys: [parentRole], _csrf: admin.csrfToken });
  const edit = await request(app).get(`/main-admin/forums/${group.id}/edit`).set('Cookie', admin.cookie);
  assert.match(edit.text, /Lock to Family Section/);

  // Parent in the section: sees it. Parent not in it whose child is: doesn't.
  const famIn = await addFamily('Section In Family');
  const inMember = await addMember('Section Parent', 'parent', famIn);
  await db.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?)').run(inMember, sectionId);
  const inParent = await addAccount(inMember, 'parent');
  const famOut = await addFamily('Section Out Family');
  const outKid = await addMember('Section Kid', 'student', famOut, '9th');
  await db.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?)').run(outKid, sectionId);
  const outParent = await addAccount(await addMember('Other Parent', 'parent', famOut), 'parent');

  assert.ok((await request(app).get('/forums?portal=parent').set('Cookie', inParent.cookie)).text.includes('Teen Parents Forum'));
  assert.ok(!(await request(app).get('/forums?portal=parent').set('Cookie', outParent.cookie)).text.includes('Teen Parents Forum'));
  assert.equal((await request(app).get(`/forums/${group.id}`).set('Cookie', outParent.cookie)).status, 403);
});
