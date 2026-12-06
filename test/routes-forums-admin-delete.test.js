// A real request: "Admins should be able to delete chat rooms or groups.
// Admins should be able to delete any posts, comments or chat submissions
// without moderator approval." A real delete (gone, no Removed/Restore)
// from Main Admin > Chat and right in the member-facing chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `forums-admin-delete-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `forums-admin-delete-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const forums = require('../utils/forums');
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
  return { cookie, csrf: extractCsrf(page.text) };
}

let n = 0;
async function createParent() {
  n += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Delete Chat Family ${n}`)).lastInsertRowid;
  const code = await generateMemberCode();
  const memberId = (await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Delete Chat Parent ${n}`, code, code, familyId)).lastInsertRowid;
  const email = `delete-chat-parent${n}@example.com`;
  const accountId = (await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(memberId, email, hashPassword('testpassword123'))).lastInsertRowid;
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/forums' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/forums').set('Cookie', cookie);
  return { cookie, csrf: extractCsrf(page.text), memberId, accountId };
}

async function makeGroupThread(name) {
  const categoryId = (await db.prepare("INSERT INTO forum_categories (name, scope) VALUES (?, 'general') RETURNING id").get(name)).id;
  const parent = await createParent();
  const threadId = await forums.createThread(categoryId, `${name} Topic`, '<p>Opening post</p>', parent.memberId, parent.accountId);
  await forums.addPost(threadId, '<p>A comment</p>', parent.memberId, parent.accountId);
  const posts = await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ? ORDER BY created_at, id').all(threadId);
  return { categoryId, threadId, firstPostId: posts[0].id, commentId: posts[1].id, parent };
}

test('Main Admin: deleting a comment removes it for good (no Removed placeholder)', async () => {
  const admin = await loginAsMainAdmin();
  const { threadId, commentId } = await makeGroupThread('Admin Delete Comment');
  const page = await request(app).get(`/main-admin/forums/threads/${threadId}`).set('Cookie', admin.cookie);
  assert.match(page.text, new RegExp(`action="/main-admin/forums/threads/${threadId}/posts/${commentId}/delete"`));
  assert.match(page.text, /Delete Post<\/button>/);

  const res = await request(app).post(`/main-admin/forums/threads/${threadId}/posts/${commentId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrf });
  assert.equal(res.status, 302);
  assert.equal(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(commentId), undefined);
  assert.ok(await db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId), 'the thread itself stays');
});

test("Main Admin: deleting a chat group's opening post deletes the whole post with its comments", async () => {
  const admin = await loginAsMainAdmin();
  const { categoryId, threadId, firstPostId } = await makeGroupThread('Admin Delete Opening');
  const res = await request(app).post(`/main-admin/forums/threads/${threadId}/posts/${firstPostId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrf });
  assert.equal(res.status, 302);
  assert.match(res.headers.location, new RegExp(`^/main-admin/forums/${categoryId}\\?`));
  assert.equal(await db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId), undefined);
  assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM forum_posts WHERE thread_id = ?').get(threadId)).c, 0);
});

test('Main Admin: Delete on the chat group page deletes a thread; Delete Chat Group on the Edit page deletes the group', async () => {
  const admin = await loginAsMainAdmin();
  const { categoryId, threadId } = await makeGroupThread('Admin Delete Group');
  const groupPage = await request(app).get(`/main-admin/forums/${categoryId}`).set('Cookie', admin.cookie);
  assert.match(groupPage.text, new RegExp(`action="/main-admin/forums/threads/${threadId}/delete"`));
  await request(app).post(`/main-admin/forums/threads/${threadId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrf });
  assert.equal(await db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId), undefined);

  const edit = await request(app).get(`/main-admin/forums/${categoryId}/edit`).set('Cookie', admin.cookie);
  assert.match(edit.text, /Delete Chat Group<\/button>/);
  const list = await request(app).get('/main-admin/forums').set('Cookie', admin.cookie);
  assert.match(list.text, new RegExp(`<form method="POST" action="/main-admin/forums/${categoryId}/delete" class="inline-block-form forum-card-delete-form"`));
  await request(app).post(`/main-admin/forums/${categoryId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrf });
  assert.equal(await db.prepare('SELECT id FROM forum_categories WHERE id = ?').get(categoryId), undefined);
});

test('Chat room: an admin deleting one message deletes only that message, never the room', async () => {
  const admin = await loginAsMainAdmin();
  const categoryId = (await db.prepare("INSERT INTO forum_categories (name, scope, is_chat_room) VALUES ('Delete Room', 'general', 1) RETURNING id").get()).id;
  const parent = await createParent();
  const threadId = await forums.createThread(categoryId, 'Delete Room', '<p>First message</p>', parent.memberId, parent.accountId);
  await db.prepare('UPDATE forum_categories SET room_thread_id = ? WHERE id = ?').run(threadId, categoryId);
  const firstId = (await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ?').get(threadId)).id;
  await request(app).post(`/main-admin/forums/threads/${threadId}/posts/${firstId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrf });
  assert.equal(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(firstId), undefined);
  assert.ok(await db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId), 'the room thread stays');
  const edit = await request(app).get(`/main-admin/forums/${categoryId}/edit`).set('Cookie', admin.cookie);
  assert.match(edit.text, /Delete Chat Room<\/button>/);
});

test('member-facing chat: an admin gets Delete on every post; a regular member cannot delete', async () => {
  const admin = await loginAsMainAdmin();
  const { threadId, commentId, parent } = await makeGroupThread('Member View Delete');
  const adminView = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', admin.cookie);
  assert.equal(adminView.status, 200);
  assert.match(adminView.text, new RegExp(`action="/forums/threads/${threadId}/posts/${commentId}/delete`));

  const memberView = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', parent.cookie);
  assert.doesNotMatch(memberView.text, /\/delete"/);
  const refused = await request(app).post(`/forums/threads/${threadId}/posts/${commentId}/delete`).set('Cookie', parent.cookie).type('form').send({ _csrf: parent.csrf });
  assert.equal(refused.status, 403);
  assert.ok(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(commentId));

  const csrf = extractCsrf(adminView.text);
  const ok = await request(app).post(`/forums/threads/${threadId}/posts/${commentId}/delete`).set('Cookie', admin.cookie).type('form').send({ _csrf: csrf });
  assert.equal(ok.status, 302);
  assert.equal(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(commentId), undefined);
});

// A real request: "Main admin portal chat room and chat group pages the
// back buttons don't work well. On mobile there should be a menu bubble
// drop down for this page."
test('Main Admin chat pages: Back goes to the right list (no chat room loop) and the title Menu is enabled', async () => {
  const admin = await loginAsMainAdmin();
  const { categoryId, threadId } = await makeGroupThread('Back Link Group');
  const roomId = (await db.prepare("INSERT INTO forum_categories (name, scope, is_chat_room) VALUES ('Back Link Room', 'general', 1) RETURNING id").get()).id;
  const parent = await createParent();
  const roomThreadId = await forums.createThread(roomId, 'Back Link Room', '<p>Hi</p>', parent.memberId, parent.accountId);
  await db.prepare('UPDATE forum_categories SET room_thread_id = ? WHERE id = ?').run(roomThreadId, roomId);

  const cases = [
    [`/main-admin/forums/${categoryId}`, '/main-admin/forums'],
    [`/main-admin/forums/threads/${threadId}`, `/main-admin/forums/${categoryId}`],
    [`/main-admin/forums/threads/${roomThreadId}`, '/main-admin/forums?tab=rooms'],
    [`/main-admin/forums/${categoryId}/edit`, `/main-admin/forums/${categoryId}`],
    [`/main-admin/forums/${roomId}/edit`, `/main-admin/forums/threads/${roomThreadId}`],
  ];
  for (const [url, back] of cases) {
    const page = await request(app).get(url).set('Cookie', admin.cookie);
    assert.equal(page.status, 200, url);
    assert.ok(page.text.includes(`<p class="subtitle no-print"><a href="${back}">&larr; Back</a></p>`), `${url} should go back to ${back}`);
    assert.match(page.text, /<span hidden data-subpages-prefix-match><\/span>/, `${url} should turn on the title Menu`);
  }
});
