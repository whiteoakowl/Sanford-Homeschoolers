// A real request: "Add polls as an option for announcements." Covers
// adding a poll on Main Admin's and Co-op Admin's Announcements form
// (utils/announcementPolls.js), voting from the portal home page card and
// the announcement page (routes/announcement-polls.js), and the results in
// Past Announcements.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `announcement-polls-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `announcement-polls-test-uploads-${process.pid}`);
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

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/announcements').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken };
}

async function loginAsAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/admin/announcements').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken };
}


let counter = 0;
async function parentAccount() {
  counter += 1;
  const familyId = (await db.prepare(`INSERT INTO families (name) VALUES ('Poll Family ${counter}') RETURNING id`).get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, 'parent', ?, 1) RETURNING id").get(`Poll Parent ${counter}`, `poll-parent-${counter}`, familyId)).id;
  const email = `poll-parent-${counter}@example.com`;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(memberId, email, hashPassword('testpassword123'))).id;
  const roleId = (await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get()).id;
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, roleId);
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/parent').set('Cookie', cookie);
  return { accountId, cookie, csrfToken: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

function pollFields(question, options, extra = {}) {
  return { addPoll: '1', pollQuestion: question, pollOptions: options, ...extra };
}

test('the Announcements form has an Add a Poll option on both admin portals', async () => {
  const main = await loginAsMainAdmin();
  const mainPage = await request(app).get('/main-admin/announcements').set('Cookie', main.cookie);
  assert.match(mainPage.text, /name="addPoll"/);
  assert.match(mainPage.text, /name="pollQuestion"/);
  assert.match(mainPage.text, /name="pollAllowMultiple"/);
  const coop = await loginAsAdmin();
  const coopPage = await request(app).get('/admin/announcements').set('Cookie', coop.cookie);
  assert.match(coopPage.text, /name="addPoll"/);
});

test('Main Admin sends an announcement with a poll; a parent votes from their home page and the results show in Past Announcements', async () => {
  const admin = await loginAsMainAdmin();
  const parent = await parentAccount();
  const res = await request(app)
    .post('/main-admin/announcements')
    .type('form')
    .set('Cookie', admin.cookie)
    .send({ _csrf: admin.csrfToken, title: 'Field trip vote', body: '<p>Help us pick.</p>', targets: ['parent'], ...pollFields('Which day?', ['Monday', 'Wednesday', '']) });
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /notice=/);

  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'Field trip vote'").get();
  const poll = await db.prepare('SELECT * FROM announcement_polls WHERE announcement_log_id = ?').get(log.id);
  assert.ok(poll);
  const options = await db.prepare('SELECT * FROM announcement_poll_options WHERE poll_id = ? ORDER BY position').all(poll.id);
  assert.deepEqual(options.map((o) => o.label), ['Monday', 'Wednesday']);
  const notif = await db.prepare("SELECT * FROM notifications WHERE member_account_id = ? AND title = 'Field trip vote'").get(parent.accountId);
  assert.equal(notif.link_url, `/announcements/${log.id}`, 'the notification opens the announcement and its poll');

  const home = await request(app).get('/parent').set('Cookie', parent.cookie);
  assert.match(home.text, /Which day\?/);
  assert.match(home.text, new RegExp(`action="/announcements/${log.id}/vote"`));

  // Without JavaScript the Vote button posts and comes back home.
  const vote = await request(app).post(`/announcements/${log.id}/vote`).type('form').set('Cookie', parent.cookie).send({ _csrf: parent.csrfToken, optionIds: String(options[1].id), next: '/parent' });
  assert.equal(vote.status, 302);
  assert.equal(vote.headers.location, '/parent');

  // With JavaScript it gets the new results back.
  const jsVote = await request(app).post(`/announcements/${log.id}/vote`).type('form').set('Cookie', parent.cookie).set('Accept', 'application/json').send({ _csrf: parent.csrfToken, optionIds: String(options[0].id) });
  assert.equal(jsVote.status, 200);
  assert.match(jsVote.body.pollHtml, /1 person voted/);
  const votes = await db.prepare('SELECT option_id FROM announcement_poll_votes WHERE poll_id = ?').all(poll.id);
  assert.deepEqual(votes.map((v) => v.option_id), [options[0].id], 'changing the vote replaces it');

  const past = await request(app).get('/main-admin/announcements').set('Cookie', admin.cookie);
  assert.match(past.text, /Which day\?/);
  assert.match(past.text, /1 person voted/);
});

test('someone the announcement was not sent to cannot see it or vote', async () => {
  const admin = await loginAsMainAdmin();
  await request(app)
    .post('/main-admin/announcements')
    .type('form')
    .set('Cookie', admin.cookie)
    .send({ _csrf: admin.csrfToken, title: 'Teachers only poll', body: '<p>Teachers</p>', targets: ['teacher'], ...pollFields('Lunch?', ['Yes', 'No']) });
  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'Teachers only poll'").get();
  const parent = await parentAccount();
  const view = await request(app).get(`/announcements/${log.id}`).set('Cookie', parent.cookie);
  assert.equal(view.status, 404);
  const option = await db.prepare('SELECT o.id FROM announcement_poll_options o JOIN announcement_polls p ON p.id = o.poll_id WHERE p.announcement_log_id = ? LIMIT 1').get(log.id);
  const vote = await request(app).post(`/announcements/${log.id}/vote`).type('form').set('Cookie', parent.cookie).send({ _csrf: parent.csrfToken, optionIds: String(option.id) });
  assert.equal(vote.status, 404);
  const votes = await db.prepare('SELECT COUNT(*) AS c FROM announcement_poll_votes WHERE option_id = ?').get(option.id);
  assert.equal(Number(votes.c), 0);
});

test('the announcement page shows the poll, and a vote only ever comes back to this site', async () => {
  const admin = await loginAsMainAdmin();
  const parent = await parentAccount();
  await request(app)
    .post('/main-admin/announcements')
    .type('form')
    .set('Cookie', admin.cookie)
    .send({ _csrf: admin.csrfToken, title: 'Snack poll', body: '<p>Snacks</p>', targets: ['parent'], ...pollFields('Snacks?', ['Fruit', 'Chips', 'Juice'], { pollAllowMultiple: '1' }) });
  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'Snack poll'").get();
  const page = await request(app).get(`/announcements/${log.id}`).set('Cookie', parent.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Snacks\?/);
  assert.match(page.text, /type="checkbox" name="optionIds"/);
  const notif = await db.prepare("SELECT read_at FROM notifications WHERE member_account_id = ? AND title = 'Snack poll'").get(parent.accountId);
  assert.ok(notif.read_at, 'opening it marks it read');

  const options = await db.prepare('SELECT o.id FROM announcement_poll_options o JOIN announcement_polls p ON p.id = o.poll_id WHERE p.announcement_log_id = ? ORDER BY o.position').all(log.id);
  const vote = await request(app).post(`/announcements/${log.id}/vote`).type('form').set('Cookie', parent.cookie).send({ _csrf: parent.csrfToken, optionIds: [String(options[0].id), String(options[2].id)], next: '//evil.example.com' });
  assert.equal(vote.headers.location, `/announcements/${log.id}`);
  const count = await db.prepare('SELECT COUNT(*) AS c FROM announcement_poll_votes WHERE member_account_id = ?').get(parent.accountId);
  assert.equal(Number(count.c), 2, 'more than one choice when the poll allows it');
});

test('a poll filled in wrong is refused and nothing is sent', async () => {
  const admin = await loginAsMainAdmin();
  const res = await request(app)
    .post('/main-admin/announcements')
    .type('form')
    .set('Cookie', admin.cookie)
    .send({ _csrf: admin.csrfToken, title: 'Bad poll send', body: '<p>x</p>', targets: ['parent'], ...pollFields('One choice?', ['Only', '']) });
  assert.match(decodeURIComponent(res.headers.location), /at least 2 choices/);
  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'Bad poll send'").get();
  assert.equal(log, undefined);
});

test('leaving Add a Poll unchecked sends a plain announcement even if poll fields have text', async () => {
  const admin = await loginAsMainAdmin();
  await request(app)
    .post('/main-admin/announcements')
    .type('form')
    .set('Cookie', admin.cookie)
    .send({ _csrf: admin.csrfToken, title: 'No poll send', body: '<p>x</p>', targets: ['parent'], pollQuestion: 'Ignored?', pollOptions: ['A', 'B'] });
  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'No poll send'").get();
  const poll = await db.prepare('SELECT * FROM announcement_polls WHERE announcement_log_id = ?').get(log.id);
  assert.equal(poll, undefined);
});

test('Co-op Admin can schedule an announcement with a poll; the poll goes out when it is sent', async () => {
  const coop = await loginAsAdmin();
  const parent = await parentAccount();
  await request(app)
    .post('/admin/announcements')
    .type('form')
    .set('Cookie', coop.cookie)
    .send({ _csrf: coop.csrfToken, title: 'Scheduled poll', body: '<p>Later</p>', targets: ['parent'], scheduledAt: '2027-01-05 09:00', ...pollFields('Coming?', ['Yes', 'No']) });
  const log = await db.prepare("SELECT * FROM announcement_log WHERE title = 'Scheduled poll'").get();
  assert.equal(log.status, 'scheduled');
  const sent = await request(app).post(`/admin/announcements/${log.id}/send`).type('form').set('Cookie', coop.cookie).send({ _csrf: coop.csrfToken });
  assert.equal(sent.status, 302);
  const notif = await db.prepare("SELECT link_url FROM notifications WHERE member_account_id = ? AND title = 'Scheduled poll'").get(parent.accountId);
  assert.equal(notif.link_url, `/announcements/${log.id}`);
  const home = await request(app).get('/parent').set('Cookie', parent.cookie);
  assert.match(home.text, /Coming\?/);
});
