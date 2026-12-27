// Spam and robot protection (utils/spamGuard.js) - a real request: "I'm
// getting a lot of spam membership requests and spam messages through the
// contact form. How can we cut down on spam and robot" - then "Go ahead
// and make all of those changes": trap field, robot timer, an hourly
// limit that holds on Netlify, content checks, email confirmation for
// membership requests, and Spam lists the admins can restore from.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `spam-guard-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `spam-guard-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const spamGuard = require('../utils/spamGuard');
const emailProvider = require('../utils/emailProvider');
const websiteSettings = require('../utils/websiteSettings');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

// Emails are captured instead of sent.
const sentEmails = [];
const realSend = emailProvider.send;
const realEmailAdmins = websiteSettings.emailAdmins;
function captureEmails(status = 'sent') {
  emailProvider.send = async (to, subject, body) => {
    sentEmails.push({ to, subject, body });
    return { status };
  };
  websiteSettings.emailAdmins = async (kind, subject, body) => {
    sentEmails.push({ to: `admins:${kind}`, subject, body });
    return [];
  };
}
test.afterEach(() => {
  emailProvider.send = realSend;
  websiteSettings.emailAdmins = realEmailAdmins;
  sentEmails.length = 0;
});

async function adminCookie() {
  const res = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  return res.headers['set-cookie'];
}

async function csrfFor(cookie, url) {
  const page = await request(app).get(url).set('Cookie', cookie);
  return { page, csrf: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

function registration(email, firstName, extra = {}) {
  return {
    _fg: '6000',
    firstName,
    lastName: 'Family',
    email,
    password: 'testpassword123',
    confirmPassword: 'testpassword123',
    handbookRead: '1',
    privacyPolicyRead: '1',
    termsRead: '1',
    signatureName: 'Test Signer',
    signedDate: '2026-12-21',
    ...extra,
  };
}

test('spam checks: timer, links, other alphabets', () => {
  assert.deepEqual(spamGuard.spamReasons({ _fg: '5000' }, { names: ['Jane Smith'], text: 'Do you have room for a 7 year old? See https://example.com' }), []);
  assert.match(spamGuard.spamReasons({}, { names: ['Jane'] })[0], /robot check/);
  assert.match(spamGuard.spamReasons({ _fg: '900' }, { names: ['Jane'] })[0], /too fast \(0\.9 seconds\)/);
  assert.ok(spamGuard.spamReasons({ _fg: '5000' }, { names: ['Get rich www.scam.example'] }).includes('Web link in the name'));
  assert.ok(spamGuard.spamReasons({ _fg: '5000' }, { text: 'http://a.example http://b.example' }).includes('2 web links in the message'));
  assert.ok(spamGuard.spamReasons({ _fg: '5000' }, { text: 'Привет, купите наши услуги сегодня' }).includes('Mostly written in another alphabet'));
});

test('contact form: real messages reach the inbox and email; spam goes to the Spam list, not email', async () => {
  captureEmails();
  const send = (body) => request(app).post('/contact/send').type('form').send({ back: '/contact', topic: 'Membership', ...body });

  await send({ _fg: '8000', name: 'Real Parent', email: 'real@example.com', message: 'When do classes start?' });
  assert.equal(sentEmails.length, 1, 'a real message is emailed');

  const fast = await send({ _fg: '400', name: 'Speedy', email: 'bot1@example.com', message: 'Buy now' });
  assert.equal(fast.status, 303, 'the sender sees the normal thank-you');
  await send({ name: 'No Script', email: 'bot2@example.com', message: 'Cheap SEO' });
  await send({ _fg: '8000', name: 'Repeat', email: 'bot3@example.com', message: 'When do classes start?' });
  await send({ _fg: '8000', name: 'Trap', email: 'bot4@example.com', message: 'x', website: 'http://spam.example' });
  assert.equal(sentEmails.length, 1, 'nothing caught was emailed');

  const rows = await db.prepare("SELECT contact_name, spam_reason FROM support_requests WHERE request_type = 'contact' ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.contact_name), ['Real Parent', 'Speedy', 'No Script', 'Repeat'], 'the trap-field robot is dropped entirely');
  assert.equal(rows[0].spam_reason, null);
  assert.match(rows[1].spam_reason, /too fast/);
  assert.match(rows[2].spam_reason, /robot check/);
  assert.match(rows[3].spam_reason, /Same message sent before/);

  const cookie = await adminCookie();
  const inbox = await request(app).get('/main-admin/support/contact').set('Cookie', cookie);
  assert.match(inbox.text, /Real Parent/);
  assert.doesNotMatch(inbox.text, /Speedy/, 'spam stays out of the inbox');
  assert.match(inbox.text, /Spam \(3\)/);
  const { page: spamPage, csrf } = await csrfFor(cookie, '/main-admin/support/contact?status=spam');
  assert.match(spamPage.text, /Speedy/);
  assert.match(spamPage.text, /Filled in too fast/);

  const repeat = await db.prepare("SELECT id FROM support_requests WHERE contact_name = 'Repeat'").get();
  await request(app).post('/main-admin/support/contact/bulk').set('Cookie', cookie).type('form').send({ _csrf: csrf, status: 'spam', bulkAction: 'notspam', ids: String(repeat.id) });
  assert.equal((await db.prepare('SELECT spam_reason FROM support_requests WHERE id = ?').get(repeat.id)).spam_reason, null, 'Not Spam moves it to the inbox');

  await request(app).post('/main-admin/support/contact/spam/delete-all').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  const left = await db.prepare("SELECT contact_name FROM support_requests WHERE request_type = 'contact' ORDER BY id").all();
  assert.deepEqual(left.map((r) => r.contact_name), ['Real Parent', 'Repeat'], 'Delete All Spam empties only the Spam list');
});

test('contact form: the hourly limit per visitor holds', async () => {
  const visitor = '203.0.113.77';
  for (let i = 0; i < spamGuard.SUBMISSION_LIMITS.contact; i++) {
    const ok = await request(app).post('/contact/send').set('X-Nf-Client-Connection-Ip', visitor).type('form').send({ _fg: '8000', name: `Visitor ${i}`, email: 'v@example.com', message: `Question number ${i}` });
    assert.equal(ok.status, 303);
  }
  const blocked = await request(app).post('/contact/send').set('X-Nf-Client-Connection-Ip', visitor).type('form').send({ _fg: '8000', name: 'Visitor', email: 'v@example.com', message: 'One more' });
  assert.equal(blocked.status, 429);
  const other = await request(app).post('/contact/send').set('X-Nf-Client-Connection-Ip', '203.0.113.78').type('form').send({ _fg: '8000', name: 'Someone Else', email: 's@example.com', message: 'Hello there' });
  assert.equal(other.status, 303, 'a different visitor is not affected');
});

test('membership request: waits for the emailed confirmation link, then reaches the admins', async () => {
  captureEmails();
  const reg = await request(app).post('/register').type('form').send(registration('confirm.me@example.com', 'Connie'));
  assert.match(reg.text, /check your email/);
  assert.equal(sentEmails.length, 1, 'only the confirmation email - the admins hear nothing yet');
  assert.equal(sentEmails[0].to, 'confirm.me@example.com');
  const token = /\/register\/confirm\?token=([^\s]+)/.exec(sentEmails[0].body)[1];

  const cookie = await adminCookie();
  let page = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(page.text, /Waiting for email confirmation \(1\)/);
  const queue = page.text.slice(0, page.text.indexOf('approvals-side-list'));
  assert.doesNotMatch(queue, /Connie Family/, 'not in the review list yet');

  const confirmed = await request(app).get(`/register/confirm?token=${token}`);
  assert.match(confirmed.text, /your email is confirmed/);
  assert.equal(sentEmails.length, 2);
  assert.match(sentEmails[1].subject, /New membership request - Connie Family/, 'the admins are told once confirmed');
  page = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(page.text.slice(0, page.text.indexOf('approvals-side-list')), /Connie Family/, 'now in the review list');

  const again = await request(app).get(`/register/confirm?token=${token}`);
  assert.match(again.text, /This link isn't valid/, 'a link works once');
});

test('membership request: no email provider means no waiting - straight to the admins', async () => {
  captureEmails('skipped');
  const reg = await request(app).post('/register').type('form').send(registration('no.email@example.com', 'Nora'));
  assert.match(reg.text, /Thanks for registering/);
  const row = await db.prepare("SELECT email_confirmed_at FROM member_accounts WHERE email = 'no.email@example.com'").get();
  assert.ok(row.email_confirmed_at);
});

test('membership request: spam is kept out of the queue, sends no emails, and can be restored or fully deleted', async () => {
  captureEmails();
  const reg = await request(app).post('/register').type('form').send(registration('spammer@example.com', 'Cheap', { _fg: '700', lastName: 'Loans https://loans.example' }));
  assert.match(reg.text, /check your email/, 'looks the same as a real request');
  assert.equal(sentEmails.length, 0, 'no confirmation and no admin email');
  const spam = await db.prepare("SELECT ma.id, ma.spam_reason, m.id AS member_id, m.family_id FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.email = 'spammer@example.com'").get();
  assert.match(spam.spam_reason, /too fast/);
  assert.match(spam.spam_reason, /Web link in the name/);

  await request(app).post('/register').type('form').send(registration('robot@example.com', 'Robot', { website: 'http://x.example' }));
  assert.equal(await db.prepare("SELECT 1 FROM member_accounts WHERE email = 'robot@example.com'").get(), undefined, 'the trap field saves nothing');

  const cookie = await adminCookie();
  const { page, csrf } = await csrfFor(cookie, '/main-admin/members?tab=approvals');
  assert.match(page.text, /Spam \(1\)/);
  assert.match(page.text, /Web link in the name/);

  await request(app).post('/main-admin/members/approvals/spam/delete-all').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(await db.prepare('SELECT 1 FROM member_accounts WHERE id = ?').get(spam.id), undefined);
  assert.equal(await db.prepare('SELECT 1 FROM members WHERE id = ?').get(spam.member_id), undefined, 'the people it added are gone too');
  assert.equal(await db.prepare('SELECT 1 FROM families WHERE id = ?').get(spam.family_id), undefined);

  // A real family caught by mistake: Not Spam puts it in the review list.
  await request(app).post('/register').type('form').send(registration('real.but.fast@example.com', 'Quick', { _fg: '1500' }));
  const fast = await db.prepare("SELECT id FROM member_accounts WHERE email = 'real.but.fast@example.com'").get();
  await request(app).post(`/main-admin/members/approvals/${fast.id}/not-spam`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  const restored = await db.prepare('SELECT spam_reason, email_confirmed_at FROM member_accounts WHERE id = ?').get(fast.id);
  assert.equal(restored.spam_reason, null);
  assert.ok(restored.email_confirmed_at, 'an admin vouching for it skips the email step');
});

test('an admin filling in the form for a family skips every check', async () => {
  captureEmails();
  const cookie = await adminCookie();
  const { csrf } = await csrfFor(cookie, '/register');
  await request(app).post('/register').set('Cookie', cookie).type('form').send({ ...registration('added.by.admin@example.com', 'Addie'), _fg: undefined, _csrf: csrf });
  const row = await db.prepare("SELECT spam_reason, email_confirmed_at FROM member_accounts WHERE email = 'added.by.admin@example.com'").get();
  assert.equal(row.spam_reason, null);
  assert.ok(row.email_confirmed_at);
  assert.ok(!sentEmails.some((e) => e.to === 'added.by.admin@example.com'), 'no confirmation email');
});
