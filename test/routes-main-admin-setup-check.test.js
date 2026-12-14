// Main Admin > Settings > Setup Check, plus the real email sender
// (utils/emailProvider.js) and how notifications use email and text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `setup-check-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/settings').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken, hub: page.text };
}

test('Settings links to Setup Check, which lists every service and what is missing', async () => {
  const { cookie, hub } = await loginAsMainAdmin();
  assert.match(hub, /href="\/main-admin\/setup-check"/);
  const page = await request(app).get('/main-admin/setup-check').set('Cookie', cookie);
  assert.equal(page.status, 200);
  for (const name of ['Email', 'Text messages', 'Online payments', 'Phone push notifications', 'File storage', 'Scheduled sending', 'Site address for links']) {
    assert.ok(page.text.includes(name), `missing ${name}`);
  }
  assert.match(page.text, /EMAIL_FROM \(and TELNYX_API_KEY/, 'tells the admin exactly what to add for email');
  assert.doesNotMatch(page.text, /RESEND/i, 'email goes through Telnyx, not Resend');
});

test('Setup Check needs a Main Admin login', async () => {
  const res = await request(app).get('/main-admin/setup-check');
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /login/);
});

test('Setup Check warns when a scheduled item is well past due', async () => {
  const { cookie } = await loginAsMainAdmin();
  await db.prepare("INSERT INTO text_campaigns (body, recipient_account_ids, recipient_count, status, scheduled_at, sent_by_portal) VALUES ('late', '[]', 0, 'scheduled', '2020-01-01 00:00:00', 'main_admin')").run();
  const page = await request(app).get('/main-admin/setup-check').set('Cookie', cookie);
  assert.match(page.text, /1 scheduled item\(s\) are more than 15 minutes late/);
  await db.prepare("DELETE FROM text_campaigns WHERE body = 'late'").run();
});

test('email: skipped until set up, then sent through Telnyx with HTML, plain text, reply-to and a portal link', async () => {
  assert.equal((await emailProvider.send('a@example.com', 'Hi', 'Body')).status, 'skipped');
  process.env.TELNYX_API_KEY = 'KEY_test';
  process.env.EMAIL_FROM = 'Co-op <hello@example.org>';
  try {
    let sent;
    const fetchImpl = async (url, opts) => { sent = { url, opts }; return { ok: true, status: 202, json: async () => ({ data: { id: 'em_1' } }) }; };
    const result = await emailProvider.send('a@example.com', 'Field Trip', '<p>Bring a <strong>lunch</strong> &amp; water.</p>', { linkUrl: 'https://site.example/announcements/3', replyTo: 'office@example.org', banner: false, fetchImpl });
    assert.deepEqual(result, { status: 'sent', detail: null, messageId: 'em_1' });
    assert.equal(sent.url, 'https://api.telnyx.com/v2/email_messages');
    assert.equal(sent.opts.headers.Authorization, 'Bearer KEY_test');
    const body = JSON.parse(sent.opts.body);
    assert.deepEqual(body.to, ['a@example.com']);
    assert.deepEqual(body.from, { email: 'hello@example.org', name: 'Co-op' });
    assert.equal(body.reply_to, 'office@example.org');
    assert.match(body.html_body, /<strong>lunch<\/strong>/);
    assert.match(body.html_body, /href="https:\/\/site.example\/announcements\/3"/);
    assert.match(body.text_body, /Bring a lunch & water\./);

    const failed = await emailProvider.send('a@example.com', 'x', 'y', { banner: false, fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ errors: [{ code: '10007', title: 'Forbidden', detail: 'Sending domain is not verified.' }] }) }) });
    assert.deepEqual([failed.status, failed.detail], ['failed', 'Sending domain is not verified.']);

    assert.match(emailProvider.buildHtml('S', 'line one\n5 < 6 & 7'), /line one<br>5 &lt; 6 &amp; 7/, 'plain-text messages are escaped');
    assert.doesNotMatch(emailProvider.buildHtml('S', '<p>ok</p><script>alert(1)</script>'), /<script>alert/, 'HTML messages are cleaned');
  } finally {
    delete process.env.TELNYX_API_KEY;
    delete process.env.EMAIL_FROM;
  }
});

test('email campaigns never go out by text, and text messages never go out by email', async () => {
  const { notify } = require('../utils/notifications');
  const account = await db.prepare('SELECT id FROM member_accounts ORDER BY id LIMIT 1').get();
  const emailNote = await notify(account.id, 'email_campaign', { title: 'News', body: '<p>Hello</p>' });
  const textNote = await notify(account.id, 'text_message', { title: 'Text Message', body: 'Hello' });
  const detail = async (id, channel) => (await db.prepare('SELECT detail FROM notification_deliveries WHERE notification_id = ? AND channel = ?').get(id, channel)).detail;
  assert.equal(await detail(emailNote, 'sms'), 'Email campaigns are only sent by email.');
  assert.equal(await detail(textNote, 'email'), 'Text messages are only sent by text.');
});
