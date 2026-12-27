// A real request: "Website settings should be a card under main admin
// portal settings gear and co-op admin portal settings gear. Be able to
// add email address for where transaction email notifications are sent
// to admins, add email for where public contact form emails are sent,
// add email for where website and account information is sent to admins.
// Set website name, city and state location."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `website-settings-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `website-settings-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');
const websiteSettings = require('../utils/websiteSettings');

const sent = [];
const realSend = emailProvider.send;
emailProvider.send = async (to, subject, body, opts = {}) => {
  sent.push({ to, subject, body, replyTo: opts.replyTo });
  return { status: 'sent', detail: null };
};
test.after(() => { emailProvider.send = realSend; });
test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));
const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

async function login() {
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  return agent;
}

test('both settings gears show a Website Settings card that opens the form', async () => {
  const agent = await login();
  const main = await agent.get('/main-admin/settings');
  assert.match(main.text, /href="\/main-admin\/settings\/website-settings"[\s\S]*?Website Settings/);
  const coop = await agent.get('/admin/settings');
  assert.match(coop.text, /href="\/admin\/settings\/website-settings"[\s\S]*?Website Settings/);
  for (const url of ['/main-admin/settings/website-settings', '/admin/settings/website-settings']) {
    const page = await agent.get(url);
    assert.equal(page.status, 200, url);
    for (const name of ['siteName', 'city', 'state']) assert.match(page.text, new RegExp(`name="${name}"`), `${url} ${name}`);
    // "The admin email address settings shouldn't be under site settings at all."
    assert.doesNotMatch(page.text, /name="(transactionsEmail|contactEmail|accountEmail|emails)"/, url);
  }
});

test('saving sets the website name and location; admin emails are set on Notifications', async () => {
  const agent = await login();
  const page = await agent.get('/main-admin/settings/website-settings');
  const bad = await agent.post('/main-admin/settings/website-settings').type('form').send({ _csrf: csrfOf(page.text), siteName: '' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Enter a website name/);

  const ok = await agent.post('/admin/settings/website-settings').type('form').send({
    _csrf: csrfOf(page.text),
    siteName: 'Sanford Co-op',
    city: 'Sanford',
    state: 'NC',
  });
  assert.equal(ok.status, 302);
  const s = await websiteSettings.getWebsiteSettings();
  assert.equal(s.siteName, 'Sanford Co-op');
  assert.equal(s.city, 'Sanford');
  assert.equal(s.state, 'NC');
  const notifPage = await agent.get('/main-admin/notifications');
  for (const [kind, emails] of [['transactions', 'treasurer@example.com, Board@Example.com'], ['contact', 'hello@example.com'], ['account', 'admin@example.com']]) {
    const res = await agent.post(`/main-admin/notifications/admin-email/${kind}`).type('form').send({ _csrf: csrfOf(notifPage.text), emails });
    assert.match(res.headers.location, /notice=/, kind);
  }
  assert.deepEqual(await websiteSettings.adminEmailsFor('transactions'), ['treasurer@example.com', 'board@example.com']);
  assert.equal((await db.prepare('SELECT org_name FROM site_settings WHERE id = 1').get()).org_name, 'Sanford Co-op');
  // City and state are saved but never added to emails.
  assert.equal(await websiteSettings.emailFooterLine(), 'Sanford Co-op');
});

test('contact form, membership requests and refund requests email the addresses set', async () => {
  sent.length = 0;
  await request(app).post('/contact/send').type('form').send({ _fg: '5000' }).send({ name: 'Pat', email: 'pat@example.com', message: 'Hi there', topic: 'Something else' });
  assert.deepEqual(sent.map((m) => m.to), ['hello@example.com']);
  assert.equal(sent[0].replyTo, 'pat@example.com');

  sent.length = 0;
  await websiteSettings.emailAdmins('account', 'New membership request - A B', 'body');
  assert.deepEqual(sent.map((m) => m.to), ['admin@example.com']);

  sent.length = 0;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Refund Parent', 'ws-refund', 'parent', 1) RETURNING id").get()).id;
  const payments = require('../utils/payments');
  const chargeId = (await db.prepare("INSERT INTO payment_charges (member_id, description, amount_cents) VALUES (?, 'Spring class fee', 5000) RETURNING id").get(memberId)).id;
  await require('../utils/refundRequests').requestRefund({ chargeId, amountCents: 2500, reason: 'Class cancelled' });
  assert.deepEqual(sent.map((m) => m.to).sort(), ['board@example.com', 'treasurer@example.com']);
  assert.match(sent[0].subject, new RegExp(`Refund request - ${payments.formatCents(2500).replace('$', '\\$')}`));
  assert.match(sent[0].body, /Refund Parent[\s\S]*Spring class fee[\s\S]*Class cancelled/);
});
