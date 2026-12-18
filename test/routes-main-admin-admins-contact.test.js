// A real request: "Admin list under main admin portal settings. If you
// click on an email address on the list it opens a screen to send an email
// and select the from and reply to email address. If you click text icon
// it goes to a text screen" + "Check box at the top of column and icon to
// email all admins" + "every email has the choice to add the reply to
// email and sent from email".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admins-contact-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admins-contact-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';
process.env.EMAIL_FROM = 'hello@coop.test';
delete process.env.EMAIL_REPLY_TO;

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');
const smsProvider = require('../utils/smsProvider');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

let seeded = null;
async function setup() {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  if (seeded) return { cookie, ...seeded };
  const pos = async (title, contact) => (await db.prepare('INSERT INTO admin_positions (title, contact_email) VALUES (?, ?)').run(title, contact)).lastInsertRowid;
  const add = async (name, email, phone) =>
    (await db.prepare("INSERT INTO members (name, barcode, member_type, email, phone, active) VALUES (?, ?, 'parent', ?, ?, 1)").run(name, name, email, phone)).lastInsertRowid;
  const presId = await pos('Contact President', 'president@coop.test');
  const treasId = await pos('Contact Treasurer', 'treasurer@gmail.com');
  const a = await add('Ann Admin', 'ann@example.com', '555-201-0001');
  const b = await add('Bob Admin', 'bob@example.com', '555-201-0002');
  await db.prepare('INSERT INTO member_admin_positions (member_id, admin_position_id) VALUES (?, ?)').run(a, presId);
  await db.prepare('INSERT INTO member_admin_positions (member_id, admin_position_id) VALUES (?, ?)').run(b, treasId);
  seeded = { a, b };
  return { cookie, a, b };
}

// A later real request: "Column for text and column for email should be
// side by side and first in each row before admin position. Icons at the
// top of each [column] to signify and a check box at the top for sending
// to all in the list."
test('the Admins list starts with Text and Email checkbox columns, each with an icon and select-all at the top', async () => {
  const { cookie, a } = await setup();
  const page = await request(app).get('/main-admin/admins').set('Cookie', cookie);
  assert.equal(page.status, 200);
  const head = page.text.slice(page.text.indexOf('<thead>'), page.text.indexOf('</thead>'));
  const ths = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]);
  assert.match(ths[0], /form="admins-text-form"[\s\S]*#icon-smartphone[\s\S]*data-select-all-for="admins-text-form"/);
  assert.match(ths[1], /form="admins-email-form"[\s\S]*#icon-mail[\s\S]*data-select-all-for="admins-email-form"/);
  assert.equal(ths[2].trim(), 'Admin Position');
  assert.match(page.text, /<form id="admins-text-form" method="GET" action="\/main-admin\/admins\/text"/);
  assert.match(page.text, /<form id="admins-email-form" method="GET" action="\/main-admin\/admins\/email"/);
  assert.match(page.text, new RegExp(`name="memberIds" value="${a}" form="admins-text-form"`));
  assert.match(page.text, new RegExp(`name="memberIds" value="${a}" form="admins-email-form"`));
  assert.match(page.text, new RegExp(`href="/main-admin/admins/email\\?memberIds=${a}"[^>]*>ann@example.com</a>`));
  assert.match(page.text, new RegExp(`href="/main-admin/admins/text\\?memberIds=${a}"`));
});

test('the email screen offers From addresses on the sending domain only, plus Reply-To choices, and sends with them', async () => {
  const { cookie, a, b } = await setup();
  const one = await request(app).get(`/main-admin/admins/email?memberIds=${a}`).set('Cookie', cookie);
  assert.equal(one.status, 200);
  assert.match(one.text, /ann@example.com/);
  assert.doesNotMatch(one.text, /bob@example.com/);
  const fromSelect = one.text.slice(one.text.indexOf('name="fromEmail"'), one.text.indexOf('</select>', one.text.indexOf('name="fromEmail"')));
  assert.match(fromSelect, /hello@coop.test/);
  assert.match(fromSelect, /president@coop.test/);
  assert.doesNotMatch(fromSelect, /treasurer@gmail.com/);
  const replySelect = one.text.slice(one.text.indexOf('name="replyTo"'));
  assert.match(replySelect, /treasurer@gmail.com/);
  assert.match(replySelect, /Type another email/);

  // No one checked: everyone.
  const all = await request(app).get('/main-admin/admins/email').set('Cookie', cookie);
  assert.match(all.text, /ann@example.com/);
  assert.match(all.text, /bob@example.com/);

  const sent = [];
  const realSend = emailProvider.send;
  emailProvider.send = async (to, subject, message, opts) => {
    sent.push({ to, subject, opts });
    return { status: 'sent' };
  };
  try {
    const res = await request(app)
      .post('/main-admin/admins/email')
      .set('Cookie', cookie)
      .type('form')
      .send({ _csrf: csrfOf(one.text), memberIds: [String(a), String(b)], fromEmail: 'president@coop.test', replyTo: '__other', replyToOther: 'board@example.org', subject: 'Meeting', message: 'See you Monday' });
    assert.equal(res.status, 302);
    assert.match(decodeURIComponent(res.headers.location), /Email sent to 2 admins/);
  } finally {
    emailProvider.send = realSend;
  }
  assert.deepEqual(sent.map((s) => s.to).sort(), ['ann@example.com', 'bob@example.com']);
  assert.equal(sent[0].opts.from, 'president@coop.test');
  assert.equal(sent[0].opts.replyTo, 'board@example.org');
});

test('an off-domain From is never used', async () => {
  assert.equal(emailProvider.senderAddress('someone@gmail.com'), 'hello@coop.test');
  assert.equal(emailProvider.senderAddress('President@Coop.test'), 'president@coop.test');
  assert.equal(emailProvider.senderAddress(''), 'hello@coop.test');
});

test('the text screen sends to the picked admins', async () => {
  const { cookie, b } = await setup();
  const page = await request(app).get(`/main-admin/admins/text?memberIds=${b}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /555-201-0002/);
  assert.match(page.text, /data-sms-char-counter/);
  const sent = [];
  const realSend = smsProvider.send;
  smsProvider.send = async (phone, message) => {
    sent.push({ phone, message });
    return { status: 'sent' };
  };
  try {
    const res = await request(app).post('/main-admin/admins/text').set('Cookie', cookie).type('form').send({ _csrf: csrfOf(page.text), memberIds: String(b), message: 'Running late' });
    assert.equal(res.status, 302);
  } finally {
    smsProvider.send = realSend;
  }
  assert.deepEqual(sent, [{ phone: '555-201-0002', message: 'Running late' }]);
});

test('the Communication email screen has From and Reply-To pickers', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  const accountId = (await db.prepare('SELECT id FROM member_accounts LIMIT 1').get()).id;
  const page = await request(app).get('/main-admin/announcements/email').set('Cookie', cookie);
  const res = await request(app).post('/main-admin/announcements/email/compose').set('Cookie', cookie).type('form').send({ _csrf: csrfOf(page.text), recipientIds: String(accountId) });
  assert.equal(res.status, 200);
  assert.match(res.text, /name="fromEmail"/);
  assert.match(res.text, /name="replyTo"/);
});
