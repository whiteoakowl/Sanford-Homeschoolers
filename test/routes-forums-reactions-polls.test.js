// A real request (with a family chat app screenshot): "The live chat
// groups should look like this and should have the options for polls and
// emoji. Chat groups should also have polls and emojis." Covers emoji
// reactions and polls (utils/chatExtras.js, routes/forums.js) in live chat
// rooms and in chat groups, and the chat room's bubble layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `chat-reactions-polls-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `chat-reactions-polls-test-uploads-${process.pid}`);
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
  const familyName = `Reaction Test Family ${familyCounter}`;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(familyName)).lastInsertRowid;
  const code = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
    .run(`Reaction Parent ${familyCounter}`, code, code, familyId);
  const email = `reactionparent${familyCounter}@example.com`;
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


async function postJson(member, url, fields) {
  return request(app).post(url).set('Cookie', member.cookie).set('Accept', 'application/json').type('form').send({ ...fields, _csrf: member.csrfToken });
}

test('reacting to a chat room message adds the emoji, and reacting again takes it back', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Reaction Room');
  const alice = await createParentAccount();
  const bob = await createParentAccount();
  const sent = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>Park day Friday?</p>' });
  assert.equal(sent.status, 200);
  const postId = sent.body.post.id;

  const first = await postJson(bob, `/forums/threads/${room.room_thread_id}/posts/${postId}/react`, { emoji: '❤️' });
  assert.equal(first.status, 200);
  assert.match(first.body.reactionsHtml, /data-react-emoji="❤️"/);
  assert.match(first.body.reactionsHtml, /chat-reaction-mine/);
  assert.match(first.body.reactionsHtml, /class="chat-reaction-count">1</);
  await postJson(alice, `/forums/threads/${room.room_thread_id}/posts/${postId}/react`, { emoji: '❤️' });

  const page = await request(app).get(`/forums/threads/${room.room_thread_id}`).set('Cookie', bob.cookie);
  assert.match(page.text, /class="chat-reaction-count">2</, 'two people reacted with the same emoji');
  assert.match(page.text, /title="Reaction Parent \d+, Reaction Parent \d+"/, 'hovering shows who reacted');

  const again = await postJson(bob, `/forums/threads/${room.room_thread_id}/posts/${postId}/react`, { emoji: '❤️' });
  assert.match(again.body.reactionsHtml, /class="chat-reaction-count">1</);
  assert.doesNotMatch(again.body.reactionsHtml, /chat-reaction-mine/);
});

test('only emoji from the picker can be used as a reaction', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Emoji Only Room');
  const alice = await createParentAccount();
  const sent = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>Hi</p>' });
  const res = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts/${sent.body.post.id}/react`, { emoji: '<script>' });
  assert.equal(res.status, 422);
  const count = await db.prepare('SELECT COUNT(*) AS c FROM forum_post_reactions WHERE post_id = ?').get(sent.body.post.id);
  assert.equal(Number(count.c), 0);
});

test('a message from another chat cannot be reacted to through this chat', async () => {
  const admin = await loginAsMainAdmin();
  const roomA = await createChatRoom(admin, 'Room A');
  const roomB = await createChatRoom(admin, 'Room B');
  const alice = await createParentAccount();
  const sent = await postJson(alice, `/forums/threads/${roomA.room_thread_id}/posts`, { body: '<p>In A</p>' });
  const res = await postJson(alice, `/forums/threads/${roomB.room_thread_id}/posts/${sent.body.post.id}/react`, { emoji: '👍' });
  assert.equal(res.status, 404);
});

test('a locked chat refuses reactions and votes from members', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Locked Reaction Room');
  const alice = await createParentAccount();
  const sent = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>Before the lock</p>' });
  const poll = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Pizza?', options: ['Yes', 'No'] });
  assert.equal(poll.status, 200);
  await db.prepare('UPDATE forum_threads SET is_locked = 1 WHERE id = ?').run(room.room_thread_id);

  const react = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts/${sent.body.post.id}/react`, { emoji: '👍' });
  assert.equal(react.status, 403);
  const pollRow = await db.prepare('SELECT id FROM forum_polls WHERE post_id = ?').get(poll.body.post.id);
  const option = await db.prepare('SELECT id FROM forum_poll_options WHERE poll_id = ? ORDER BY position LIMIT 1').get(pollRow.id);
  const vote = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls/${pollRow.id}/vote`, { optionIds: String(option.id) });
  assert.equal(vote.status, 403);
  const page = await request(app).get(`/forums/threads/${room.room_thread_id}`).set('Cookie', alice.cookie);
  assert.doesNotMatch(page.text, /data-chat-react-open/, 'no react button while locked');
});

test('posting a poll in a chat room, voting, and changing the vote', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Poll Room');
  const alice = await createParentAccount();
  const bob = await createParentAccount();
  const created = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Which day for the field trip?', options: ['Monday', 'Wednesday', ''] });
  assert.equal(created.status, 200);
  assert.match(created.body.post.html, /data-chat-poll/);
  assert.match(created.body.post.html, /Which day for the field trip\?/);
  assert.match(created.body.post.html, /type="radio"/, 'one choice unless more are allowed');

  const pollRow = await db.prepare('SELECT * FROM forum_polls WHERE post_id = ?').get(created.body.post.id);
  const options = await db.prepare('SELECT * FROM forum_poll_options WHERE poll_id = ? ORDER BY position').all(pollRow.id);
  assert.deepEqual(options.map((o) => o.label), ['Monday', 'Wednesday'], 'blank choices are dropped');

  const vote1 = await postJson(bob, `/forums/threads/${room.room_thread_id}/polls/${pollRow.id}/vote`, { optionIds: String(options[0].id) });
  assert.equal(vote1.status, 200);
  assert.match(vote1.body.pollHtml, /1 person voted/);
  // Trying to pick both on a one-choice poll keeps only one.
  const vote2 = await postJson(bob, `/forums/threads/${room.room_thread_id}/polls/${pollRow.id}/vote`, { optionIds: [String(options[1].id), String(options[0].id)] });
  assert.equal(vote2.status, 200);
  const votes = await db.prepare('SELECT option_id FROM forum_poll_votes WHERE poll_id = ? AND member_id = ?').all(pollRow.id, bob.memberId);
  assert.deepEqual(votes.map((v) => v.option_id), [options[1].id]);

  await postJson(alice, `/forums/threads/${room.room_thread_id}/polls/${pollRow.id}/vote`, { optionIds: String(options[1].id) });
  const page = await request(app).get(`/forums/threads/${room.room_thread_id}`).set('Cookie', alice.cookie);
  assert.match(page.text, /2 people voted/);
  assert.match(page.text, /style="width:100%"/);
});

test('a poll can allow more than one choice', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Multi Poll Room');
  const alice = await createParentAccount();
  const created = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Snacks to bring?', options: ['Fruit', 'Crackers', 'Juice'], allowMultiple: '1' });
  assert.match(created.body.post.html, /type="checkbox"/);
  const pollRow = await db.prepare('SELECT * FROM forum_polls WHERE post_id = ?').get(created.body.post.id);
  const options = await db.prepare('SELECT * FROM forum_poll_options WHERE poll_id = ? ORDER BY position').all(pollRow.id);
  await postJson(alice, `/forums/threads/${room.room_thread_id}/polls/${pollRow.id}/vote`, { optionIds: [String(options[0].id), String(options[2].id)] });
  const votes = await db.prepare('SELECT COUNT(*) AS c FROM forum_poll_votes WHERE poll_id = ?').get(pollRow.id);
  assert.equal(Number(votes.c), 2);
});

test('a poll needs a question and at least 2 different choices', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Bad Poll Room');
  const alice = await createParentAccount();
  const noQuestion = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: ' ', options: ['A', 'B'] });
  assert.equal(noQuestion.status, 422);
  const oneChoice = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Q?', options: ['A', ''] });
  assert.equal(oneChoice.status, 422);
  const same = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Q?', options: ['Yes', 'yes'] });
  assert.equal(same.status, 422);
  const tooMany = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Q?', options: Array.from({ length: 11 }, (_, i) => `Choice ${i}`) });
  assert.equal(tooMany.status, 422);
  const polls = await db.prepare('SELECT COUNT(*) AS c FROM forum_polls p JOIN forum_posts fp ON fp.id = p.post_id WHERE fp.thread_id = ?').get(room.room_thread_id);
  assert.equal(Number(polls.c), 0);
});

test('the live feed sends new messages as ready-made bubbles and other people\'s reactions on messages already showing', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Feed Room');
  const alice = await createParentAccount();
  const bob = await createParentAccount();
  const first = await postJson(alice, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>First</p>' });
  const firstId = first.body.post.id;
  await postJson(bob, `/forums/threads/${room.room_thread_id}/posts/${firstId}/react`, { emoji: '😂' });
  const second = await postJson(bob, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>Second</p>' });

  const feed = await request(app).get(`/forums/threads/${room.room_thread_id}/feed.json?afterId=${firstId}&sinceId=${firstId}`).set('Cookie', alice.cookie);
  assert.equal(feed.status, 200);
  assert.equal(feed.body.posts.length, 1);
  assert.equal(feed.body.posts[0].id, second.body.post.id);
  assert.match(feed.body.posts[0].html, /class="chat-bubble chat-bubble-\w+"/);
  assert.match(feed.body.posts[0].html, /<p>Second<\/p>/);
  assert.equal(feed.body.posts[0].chatDayLabel, 'Today');
  assert.match(feed.body.updates[firstId].reactionsHtml, /😂/);
  assert.equal(feed.body.updates[second.body.post.id], undefined, 'a message with no reactions or poll is left out');
});

test('the chat room page shows the bubble layout, a Today divider, and the Poll/Emoji composer', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Layout Room');
  const alice = await createParentAccount();
  await postJson(alice, `/forums/threads/${room.room_thread_id}/posts`, { body: '<p>Hello</p>' });
  const page = await request(app).get(`/forums/threads/${room.room_thread_id}`).set('Cookie', alice.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /class="chat-day-divider"[^>]*><span>Today<\/span>/);
  assert.match(page.text, /class="forum-post chat-msg chat-msg-mine"/);
  assert.match(page.text, /class="chat-msg-time"[^>]*>\d{1,2}:\d{2}(am|pm)</);
  assert.match(page.text, /data-chat-poll-open/);
  assert.match(page.text, /data-chat-emoji-open/);
  assert.match(page.text, /data-placeholder="Type a message..."/);
  assert.match(page.text, /data-chat-emoji-picker/);
  assert.match(page.text, /chat-extras\.js/);
});

test('chat groups (threads) have reactions and polls too', async () => {
  const admin = await loginAsMainAdmin();
  await request(app).post('/main-admin/forums').set('Cookie', admin.cookie).type('form').send({ name: 'Poll Group', scope: 'general', allowComments: 'on', _csrf: admin.csrfToken });
  const category = await db.prepare("SELECT * FROM forum_categories WHERE name = 'Poll Group'").get();
  const alice = await createParentAccount();
  const created = await request(app).post(`/forums/${category.id}/threads`).set('Cookie', alice.cookie).type('form').send({ title: 'Spring plans', body: '<p>Ideas?</p>', _csrf: alice.csrfToken });
  assert.equal(created.status, 302);
  const threadId = Number(created.headers.location.split('/').pop());

  const pollRes = await request(app)
    .post(`/forums/threads/${threadId}/polls`)
    .set('Cookie', alice.cookie)
    .type('form')
    .send({ question: 'Zoo or museum?', options: ['Zoo', 'Museum'], _csrf: alice.csrfToken });
  assert.equal(pollRes.status, 302, 'without JavaScript the poll form posts and comes back to the thread');
  assert.equal(pollRes.headers.location, `/forums/threads/${threadId}`);

  const page = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', alice.cookie);
  assert.match(page.text, /Zoo or museum\?/);
  assert.match(page.text, /data-chat-poll-form/);
  assert.match(page.text, /data-chat-react-open/);
  assert.match(page.text, />Post Reply</);
  assert.match(page.text, /data-chat-poll-open/);

  const pollRow = await db.prepare('SELECT pl.id FROM forum_polls pl JOIN forum_posts p ON p.id = pl.post_id WHERE p.thread_id = ?').get(threadId);
  const option = await db.prepare('SELECT id FROM forum_poll_options WHERE poll_id = ? ORDER BY position LIMIT 1').get(pollRow.id);
  const vote = await request(app).post(`/forums/threads/${threadId}/polls/${pollRow.id}/vote`).set('Cookie', alice.cookie).type('form').send({ optionIds: String(option.id), _csrf: alice.csrfToken });
  assert.equal(vote.status, 302);
  const after = await request(app).get(`/forums/threads/${threadId}`).set('Cookie', alice.cookie);
  assert.match(after.text, /1 person voted/);
});

test('a poll with a blocked word is not posted', async () => {
  const admin = await loginAsMainAdmin();
  const room = await createChatRoom(admin, 'Blocked Poll Room');
  await db.prepare("UPDATE forum_categories SET blocked_words = 'badword' WHERE id = ?").run(room.id);
  const alice = await createParentAccount();
  const res = await postJson(alice, `/forums/threads/${room.room_thread_id}/polls`, { question: 'Is this a badword?', options: ['Yes', 'No'] });
  assert.equal(res.status, 422);
  const polls = await db.prepare('SELECT COUNT(*) AS c FROM forum_polls p JOIN forum_posts fp ON fp.id = p.post_id WHERE fp.thread_id = ?').get(room.room_thread_id);
  assert.equal(Number(polls.c), 0);
});
