// Coverage for a real request: "Add moderation settings to chat room and
// chat groups. Be able to select words that trigger a notification to the
// moderator. Immediately lock the chat room or group if the trigger words
// is said. Lock it to where curse words can't be used." See
// utils/chatModeration.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `chat-moderation-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `chat-moderation-test-uploads-${process.pid}`);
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

let familyCounter = 0;
async function createParentAccount() {
  familyCounter += 1;
  const familyName = `Moderation Family ${familyCounter}`;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(familyName)).lastInsertRowid;
  const code = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Mod Parent ${familyCounter}`, code, code, familyId);
  const email = `modparent${familyCounter}@example.com`;
  const password = 'testpassword123';
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(parentInfo.lastInsertRowid, email, hashPassword(password));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.lastInsertRowid, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password, next: '/forums' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/forums').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text), memberId: parentInfo.lastInsertRowid };
}

async function createChatRoom(admin, name) {
  const res = await request(app)
    .post('/main-admin/forums')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ name, scope: 'general', isChatRoom: 'on', _csrf: admin.csrfToken });
  assert.equal(res.status, 302);
  const category = await db.prepare('SELECT * FROM forum_categories WHERE name = ?').get(name);
  return category;
}


const chatModeration = require('../utils/chatModeration');

async function saveModeration(admin, category, fields) {
  const res = await request(app)
    .post(`/main-admin/forums/${category.id}/settings`)
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ name: category.name, allowComments: 'on', _csrf: admin.csrfToken, ...fields });
  assert.equal(res.status, 302);
  return db.prepare('SELECT * FROM forum_categories WHERE id = ?').get(category.id);
}

function postToRoom(user, category, body) {
  return request(app)
    .post(`/forums/threads/${category.room_thread_id}/posts`)
    .set('Cookie', user.cookie)
    .set('X-CSRF-Token', user.csrfToken)
    .set('Accept', 'application/json')
    .send({ body });
}

test('curse-word detection: catches disguised spellings, leaves normal words alone', () => {
  for (const bad of ['what the fuck', 'sh1t', 'f u c k this', 'you @ss', 'fuuuuck', 'BULLSHIT', '<p>a <b>bitch</b></p>', 'shithead', 'damn it']) {
    assert.ok(chatModeration.findProfanity(bad), `should catch: ${bad}`);
  }
  for (const ok of ['my class assignment', 'spicy tacos', 'Charles Dickens', 'a peacock', 'I pricked my finger', 'assess', 'bass guitar', 'Scunthorpe', 'cocktail', 'Hancock']) {
    assert.equal(chatModeration.findProfanity(ok), null, `false alarm: ${ok}`);
  }
});

test('trigger words: phrases and word endings match, other words don\'t', () => {
  const list = chatModeration.parseWordList('Kill myself, gun\nmeet up');
  assert.deepEqual(list, ['kill myself', 'gun', 'meet up']);
  assert.equal(chatModeration.findListed('I want to KILL   myself', list), 'kill myself');
  assert.equal(chatModeration.findListed('he has guns', list), 'gun');
  assert.equal(chatModeration.findListed('we begun the lesson', list), null);
  assert.equal(chatModeration.findListed('let\'s meet up later', list), 'meet up');
});

test('Edit page shows the Moderation settings and saves them', async () => {
  const admin = await loginAsMainAdmin();
  const category = await createChatRoom(admin, 'Settings Room');
  const page = await request(app).get(`/main-admin/forums/${category.id}/edit`).set('Cookie', admin.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h2>Moderation<\/h2>/);
  assert.match(page.text, /name="blockProfanity"/);
  assert.match(page.text, /name="suggestedTriggers" value="suicide"/);
  const saved = await saveModeration(admin, category, { blockProfanity: 'on', blockedWords: 'stupid\nshut up', suggestedTriggers: ['suicide', 'gun'], triggerWords: 'Secret Club' });
  assert.equal(Number(saved.block_profanity), 1);
  assert.equal(saved.blocked_words, 'stupid\nshut up');
  assert.deepEqual(saved.trigger_words.split('\n'), ['suicide', 'gun', 'secret club']);
  const again = await request(app).get(`/main-admin/forums/${category.id}/edit`).set('Cookie', admin.cookie);
  assert.match(again.text, /name="suggestedTriggers" value="suicide" checked/);
  assert.match(again.text, /secret club<\/textarea>/);
  // The chat room's own admin page links to its settings.
  const roomPage = await request(app).get(`/main-admin/forums/threads/${category.room_thread_id}`).set('Cookie', admin.cookie);
  assert.match(roomPage.text, new RegExp(`href="/main-admin/forums/${category.id}/edit"`));
});

test('curse words are refused when blocking is on, allowed when it\'s off', async () => {
  const admin = await loginAsMainAdmin();
  const category = await createChatRoom(admin, 'Clean Room');
  const parent = await createParentAccount();
  const before = await postToRoom(parent, category, 'well shit');
  assert.equal(before.status, 200, 'blocking is off by default');

  await saveModeration(admin, category, { blockProfanity: 'on', blockedWords: 'stupid' });
  const blocked = await postToRoom(parent, category, 'this is bullsh1t');
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, chatModeration.BLOCKED_MESSAGE);
  const extra = await postToRoom(parent, category, 'that is stupid');
  assert.equal(extra.status, 422);
  const fine = await postToRoom(parent, category, 'Great class today!');
  assert.equal(fine.status, 200);
  // A blocked message is kept hidden for moderators, never shown to members.
  const stored = await db.prepare("SELECT status, removed_reason FROM forum_posts WHERE thread_id = ? AND body_html LIKE '%bullsh1t%'").get(category.room_thread_id);
  assert.equal(stored.status, 'removed');
  assert.equal(stored.removed_reason, 'blocked_word');
  const memberFeed = await request(app).get(`/forums/threads/${category.room_thread_id}/feed.json`).set('Cookie', parent.cookie);
  assert.ok(!JSON.stringify(memberFeed.body).includes('bullsh1t'));
  assert.ok(!memberFeed.body.posts.some((p) => p.removed_reason === 'blocked_word'), 'members don\'t even see a placeholder');
  const memberPage = await request(app).get(`/forums/threads/${category.room_thread_id}`).set('Cookie', parent.cookie);
  assert.doesNotMatch(memberPage.text, /bullsh1t|This post was removed/);
  const adminPage = await request(app).get(`/main-admin/forums/threads/${category.room_thread_id}`).set('Cookie', admin.cookie);
  assert.match(adminPage.text, /Not posted - it had a blocked or curse word/);
  assert.match(adminPage.text, /this is bullsh1t/);
  const unlocked = await db.prepare('SELECT moderation_locked FROM forum_categories WHERE id = ?').get(category.id);
  assert.equal(Number(unlocked.moderation_locked), 0, 'a curse word alone doesn\'t lock the chat');
});

test('a trigger word locks the chat at once, hides the message and alerts the moderators', async () => {
  const admin = await loginAsMainAdmin();
  const category = await createChatRoom(admin, 'Trigger Room');
  const moderator = await createParentAccount();
  const parent = await createParentAccount();
  const other = await createParentAccount();
  await saveModeration(admin, category, { suggestedTriggers: ['meet up'], moderatorMemberId: String(moderator.memberId) });

  const res = await postToRoom(parent, category, 'Want to meet up after class?');
  assert.equal(res.status, 422);
  assert.equal(res.body.error, chatModeration.LOCKED_MESSAGE);

  const cat = await db.prepare('SELECT * FROM forum_categories WHERE id = ?').get(category.id);
  assert.equal(Number(cat.moderation_locked), 1);
  assert.match(cat.moderation_lock_reason, /"meet up" used by Mod Parent/);

  const hidden = await db.prepare("SELECT status, removed_reason FROM forum_posts WHERE thread_id = ? AND body_html LIKE '%meet up after class%'").get(category.room_thread_id);
  assert.equal(hidden.status, 'removed', 'kept for the moderator, hidden from members');
  assert.equal(hidden.removed_reason, 'trigger_word');

  // The assigned moderator and the Main Admin both get the alert.
  const modAcct = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(moderator.memberId);
  const modNote = await db.prepare("SELECT * FROM notifications WHERE member_account_id = ? AND type_key = 'chat_moderation_alert'").get(modAcct.id);
  assert.ok(modNote, 'moderator notified');
  assert.match(modNote.title, /Chat locked: Trigger Room/);
  assert.match(modNote.body, /meet up/);
  assert.equal(modNote.link_url, `/forums/threads/${category.room_thread_id}`);
  const mainAdmin = await db.prepare('SELECT id FROM member_accounts WHERE email = ?').get(process.env.MAIN_ADMIN_EMAIL);
  const adminNote = await db.prepare("SELECT * FROM notifications WHERE member_account_id = ? AND type_key = 'chat_moderation_alert'").get(mainAdmin.id);
  assert.ok(adminNote, 'main admin notified');
  assert.equal(adminNote.link_url, `/main-admin/forums/threads/${category.room_thread_id}`);

  // Locked: nobody else can post, even a harmless message.
  const blocked = await postToRoom(other, category, 'hello?');
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error, chatModeration.LOCKED_MESSAGE);
  const feed = await request(app).get(`/forums/threads/${category.room_thread_id}/feed.json`).set('Cookie', other.cookie);
  assert.ok(!JSON.stringify(feed.body).includes('meet up after class'), 'the hidden message never reaches other members');
  const page = await request(app).get(`/forums/threads/${category.room_thread_id}`).set('Cookie', other.cookie);
  assert.match(page.text, /This chat is locked/);
  assert.doesNotMatch(page.text, /data-chat-room-form/);
  assert.doesNotMatch(page.text, /moderation-unlock/);
  assert.doesNotMatch(page.text, /meet up after class/);

  // The moderator sees the Unlock button, can still post, and unlocks it.
  const modPage = await request(app).get(`/forums/threads/${category.room_thread_id}`).set('Cookie', moderator.cookie);
  assert.match(modPage.text, /Unlock Chat/);
  assert.match(modPage.text, /meet up after class/);
  assert.equal((await postToRoom(moderator, category, 'Let\'s keep plans to the co-op, everyone. Can we meet up at co-op instead?')).status, 200, 'moderator posts never lock');
  const nonMod = await request(app)
    .post(`/forums/${category.id}/moderation-unlock`)
    .set('Cookie', other.cookie)
    .type('form')
    .send({ _csrf: other.csrfToken });
  assert.equal(nonMod.status, 403);
  const un = await request(app)
    .post(`/forums/${category.id}/moderation-unlock`)
    .set('Cookie', moderator.cookie)
    .type('form')
    .send({ _csrf: moderator.csrfToken });
  assert.equal(un.status, 302);
  assert.equal((await postToRoom(other, category, 'hello again')).status, 200);
});

test('chat groups: trigger words in a new thread lock the group; Main Admin can unlock', async () => {
  const admin = await loginAsMainAdmin();
  await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name: 'Trigger Group', scope: 'general', _csrf: admin.csrfToken });
  const group = await db.prepare("SELECT * FROM forum_categories WHERE name = 'Trigger Group'").get();
  await saveModeration(admin, group, { triggerWords: 'bomb', blockProfanity: 'on' });
  const parent = await createParentAccount();

  const curse = await request(app).post(`/forums/${group.id}/threads`).set('Cookie', parent.cookie).type('form').send({ title: 'Hi', body: 'damn', _csrf: parent.csrfToken });
  assert.equal(curse.status, 302);
  assert.match(decodeURIComponent(curse.headers.location), /isn't allowed in this chat/);

  const res = await request(app).post(`/forums/${group.id}/threads`).set('Cookie', parent.cookie).type('form').send({ title: 'Science', body: 'How do you make a bomb volcano', _csrf: parent.csrfToken });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /locked while a moderator/);
  const after = await db.prepare('SELECT moderation_locked FROM forum_categories WHERE id = ?').get(group.id);
  assert.equal(Number(after.moderation_locked), 1);
  const groupPage = await request(app).get(`/forums/${group.id}`).set('Cookie', parent.cookie);
  assert.match(groupPage.text, /This chat is locked/);
  assert.doesNotMatch(groupPage.text, /\+ New Thread/);
  const listPage = await request(app).get('/main-admin/forums').set('Cookie', admin.cookie);
  assert.match(listPage.text, /Locked by trigger word/);

  const edit = await request(app).get(`/main-admin/forums/${group.id}/edit`).set('Cookie', admin.cookie);
  assert.match(edit.text, /Locked by a trigger word/);
  const un = await request(app).post(`/main-admin/forums/${group.id}/moderation-unlock`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrfToken });
  assert.equal(un.status, 302);
  const unlocked = await db.prepare('SELECT moderation_locked FROM forum_categories WHERE id = ?').get(group.id);
  assert.equal(Number(unlocked.moderation_locked), 0);
});

test('editing a post into a trigger word also locks and hides it', async () => {
  const admin = await loginAsMainAdmin();
  await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name: 'Edit Group', scope: 'general', _csrf: admin.csrfToken });
  const group = await db.prepare("SELECT * FROM forum_categories WHERE name = 'Edit Group'").get();
  await saveModeration(admin, group, { suggestedTriggers: ['phone number'] });
  const parent = await createParentAccount();
  await request(app).post(`/forums/${group.id}/threads`).set('Cookie', parent.cookie).type('form').send({ title: 'Carpool', body: 'Anyone near town?', _csrf: parent.csrfToken });
  const thread = await db.prepare('SELECT id FROM forum_threads WHERE category_id = ? AND title = ?').get(group.id, 'Carpool');
  const post = await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ?').get(thread.id);
  await request(app).post(`/forums/threads/${thread.id}/posts/${post.id}/edit`).set('Cookie', parent.cookie).type('form').send({ body: 'text me, my phone number is 555', _csrf: parent.csrfToken });
  const row = await db.prepare('SELECT status FROM forum_posts WHERE id = ?').get(post.id);
  assert.equal(row.status, 'removed');
  const cat = await db.prepare('SELECT moderation_locked FROM forum_categories WHERE id = ?').get(group.id);
  assert.equal(Number(cat.moderation_locked), 1);
});

test('moderators see removed posts and every earlier version of an edited post', async () => {
  const admin = await loginAsMainAdmin();
  await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name: 'History Group', scope: 'general', _csrf: admin.csrfToken });
  const group = await db.prepare("SELECT * FROM forum_categories WHERE name = 'History Group'").get();
  const moderator = await createParentAccount();
  const parent = await createParentAccount();
  const other = await createParentAccount();
  await saveModeration(admin, group, { moderatorMemberId: String(moderator.memberId) });
  await request(app).post(`/forums/${group.id}/threads`).set('Cookie', parent.cookie).type('form').send({ title: 'Field trip', body: 'I said something mean about Sam', _csrf: parent.csrfToken });
  const thread = await db.prepare('SELECT id FROM forum_threads WHERE category_id = ?').get(group.id);
  const post = await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ?').get(thread.id);
  // The author "deletes" their words by editing them away.
  await request(app).post(`/forums/threads/${thread.id}/posts/${post.id}/edit`).set('Cookie', parent.cookie).type('form').send({ body: '.', _csrf: parent.csrfToken });

  const modPage = await request(app).get(`/forums/threads/${thread.id}`).set('Cookie', moderator.cookie);
  assert.match(modPage.text, /Earlier version \(1\)/);
  assert.match(modPage.text, /I said something mean about Sam/);
  assert.match(modPage.text, /Before the edit on .* by Mod Parent/);
  const adminPage = await request(app).get(`/main-admin/forums/threads/${thread.id}`).set('Cookie', admin.cookie);
  assert.match(adminPage.text, /I said something mean about Sam/);
  const otherPage = await request(app).get(`/forums/threads/${thread.id}`).set('Cookie', other.cookie);
  assert.doesNotMatch(otherPage.text, /I said something mean|Earlier version/);
  const authorPage = await request(app).get(`/forums/threads/${thread.id}`).set('Cookie', parent.cookie);
  assert.doesNotMatch(authorPage.text, /I said something mean|Earlier version/);

  // A moderator trashes a post: it disappears for members, moderators
  // still see it (no Restore).
  await request(app).post(`/forums/threads/${thread.id}/posts/${post.id}/remove`).set('Cookie', moderator.cookie).type('form').send({ _csrf: moderator.csrfToken });
  const after = await request(app).get(`/forums/threads/${thread.id}`).set('Cookie', other.cookie);
  assert.doesNotMatch(after.text, /This post was removed/);
  assert.ok(!after.text.includes(`data-post-id="${post.id}"`));
  const modAfter = await request(app).get(`/forums/threads/${thread.id}`).set('Cookie', moderator.cookie);
  assert.match(modAfter.text, /Deleted by a moderator - only moderators can see this/);
  assert.match(modAfter.text, /I said something mean about Sam/);
  assert.doesNotMatch(modAfter.text, /Restore/);
});

test('a member can delete their own message; admins and moderators still see it; Main Admin trash deletes for good', async () => {
  const admin = await loginAsMainAdmin();
  const category = await createChatRoom(admin, 'Self Delete Room');
  await saveModeration(admin, category, {});
  const author = await createParentAccount();
  const other = await createParentAccount();
  const mine = (await postToRoom(author, category, 'oops wrong chat')).body.post;
  assert.equal(mine.canDelete, true);
  const theirs = (await postToRoom(other, category, 'not yours to delete')).body.post;

  // Only your own message has a trash icon, and you can't trash someone else's.
  const page = await request(app).get(`/forums/threads/${category.room_thread_id}`).set('Cookie', author.cookie);
  assert.ok(page.text.includes(`posts/${mine.id}/remove`));
  assert.ok(!page.text.includes(`posts/${theirs.id}/remove`));
  const denied = await request(app).post(`/forums/threads/${category.room_thread_id}/posts/${theirs.id}/remove`).set('Cookie', author.cookie).type('form').send({ _csrf: author.csrfToken });
  assert.equal(denied.status, 403);
  const feed = await request(app).get(`/forums/threads/${category.room_thread_id}/feed.json`).set('Cookie', author.cookie);
  assert.equal(feed.body.posts.find((p) => p.id === theirs.id).canDelete, false);

  const del = await request(app).post(`/forums/threads/${category.room_thread_id}/posts/${mine.id}/remove`).set('Cookie', author.cookie).type('form').send({ _csrf: author.csrfToken });
  assert.equal(del.status, 302);
  const row = await db.prepare('SELECT status, removed_reason FROM forum_posts WHERE id = ?').get(mine.id);
  assert.equal(row.status, 'removed');
  assert.equal(row.removed_reason, 'author');
  for (const viewer of [author, other]) {
    const v = await request(app).get(`/forums/threads/${category.room_thread_id}`).set('Cookie', viewer.cookie);
    assert.doesNotMatch(v.text, /oops wrong chat/);
  }
  const adminView = await request(app).get(`/main-admin/forums/threads/${category.room_thread_id}`).set('Cookie', admin.cookie);
  assert.match(adminView.text, /Deleted by Mod Parent \d+ - only moderators can see this/);
  assert.match(adminView.text, /oops wrong chat/);
  assert.doesNotMatch(adminView.text, /Restore/);

  // Main Admin trash: gone for good.
  const gone = await request(app).post(`/main-admin/forums/threads/${category.room_thread_id}/posts/${mine.id}/remove`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrfToken });
  assert.equal(gone.status, 302);
  assert.equal(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(mine.id), undefined);
  // A post id from another thread can't be deleted through this one.
  await request(app).post(`/main-admin/forums/threads/999999/posts/${theirs.id}/remove`).set('Cookie', admin.cookie).type('form').send({ _csrf: admin.csrfToken });
  assert.ok(await db.prepare('SELECT id FROM forum_posts WHERE id = ?').get(theirs.id));
});

test('message header: name and title on one row with the date under them, or name and date on one row', async () => {
  const admin = await loginAsMainAdmin();
  const category = await createChatRoom(admin, 'Header Room');
  await saveModeration(admin, category, {});
  const parent = await createParentAccount();
  await postToRoom(parent, category, 'no title here');
  const page = await request(app).get(`/main-admin/forums/threads/${category.room_thread_id}`).set('Cookie', admin.cookie);
  assert.match(page.text, /<div class="forum-post-header forum-post-header-inline">\s*<div class="forum-post-name-row">\s*<span class="forum-post-author">Mod Parent \d+<\/span>\s*<span class="hint forum-post-date">/);
  assert.doesNotMatch(page.text, /Message &middot;/);
});
