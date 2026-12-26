// A real request: "Be able to add policies that are initiated to the
// membership form like the co-op enrollment fee form. Also add the
// signature features like co-op enrollment form." Plus: "Please make your
// payment should say. Your paying will be due 3 days after your
// membership is approved..." and the Membership Form quick link removed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-policies-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-policies-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const membershipHandbook = require('../utils/membershipHandbook');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];
const registration = (overrides) => ({
  firstName: 'Paige',
  lastName: 'Policy',
  email: 'paige.policy@example.com',
  password: 'testpassword123',
  confirmPassword: 'testpassword123',
  handbookRead: '1',
  privacyPolicyRead: '1',
  termsRead: '1',
  signatureName: 'Paige Ann Policy',
  signatureStyle: 'greatvibes',
  signedDate: '2026-12-18',
  ...overrides,
});

test('membership policies are initialed, the form is signed, and admins can read what was signed', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const settings = await request(app).get('/main-admin/members?tab=settings').set('Cookie', cookie);
  assert.match(settings.text, /settingsTab=policies/);
  const csrf = csrfOf(settings.text);

  for (const [title, description] of [['Drop-off', 'Stay on campus with your children.'], ['Volunteering', 'Every family helps twice a semester.']]) {
    const add = await request(app).post('/main-admin/members/settings/policies').set('Cookie', cookie).type('form').send({ _csrf: csrf, title, description });
    assert.equal(add.status, 302);
  }
  const tab = await request(app).get('/main-admin/members?tab=settings&settingsTab=policies').set('Cookie', cookie);
  assert.match(tab.text, /Drop-off/);
  assert.match(tab.text, /data-reorder-url="\/main-admin\/members\/settings\/policies\/reorder"/);
  const ids = (await db.prepare('SELECT id FROM membership_policies ORDER BY position').all()).map((r) => r.id);
  const reorder = await request(app).post('/main-admin/members/settings/policies/reorder').set('Cookie', cookie).set('X-CSRF-Token', csrf).send({ ids: [...ids].reverse() });
  assert.equal(reorder.status, 200);

  const form = await request(app).get('/register');
  assert.match(form.text, /<h2>Membership Policies<\/h2>/);
  assert.ok(form.text.indexOf('Volunteering') < form.text.indexOf('Drop-off'), 'reordered');
  assert.match(form.text, /name="membershipPolicyIds"/);
  assert.match(form.text, /<h2>Signature<\/h2>/);
  assert.match(form.text, /name="signatureName"/);
  assert.match(form.text, /Great Vibes/);

  // Every policy has to be checked, and the form signed.
  const oneChecked = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration({ membershipPolicyIds: [String(ids[0])] }));
  assert.match(oneChecked.text, /check every policy/);
  const unsigned = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration({ membershipPolicyIds: ids.map(String), signatureName: '' }));
  assert.match(unsigned.text, /type your full name/);
  assert.equal(await db.prepare("SELECT id FROM member_accounts WHERE email = 'paige.policy@example.com'").get(), undefined);

  const ok = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration({ membershipPolicyIds: ids.map(String) }));
  assert.equal(ok.status, 200);
  const account = await db.prepare("SELECT member_id FROM member_accounts WHERE email = 'paige.policy@example.com'").get();
  const agreement = await db.prepare('SELECT * FROM membership_policy_agreements WHERE member_id = ?').get(account.member_id);
  assert.equal(agreement.initials, 'PAP');
  assert.equal(agreement.signature_style, 'greatvibes');
  assert.equal(JSON.parse(agreement.policies_json).length, 2);

  const requests = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(requests.text, new RegExp(`/main-admin/members/${account.member_id}/membership-signature`));
  const signed = await request(app).get(`/main-admin/members/${account.member_id}/membership-signature`).set('Cookie', cookie);
  assert.equal(signed.status, 200);
  assert.match(signed.text, /Paige Ann Policy/);
  assert.match(signed.text, /PAP/);
  assert.match(signed.text, /12-18-2026/);
});

test('payment wording says when the invoice is due and where to find it', async () => {
  await membershipHandbook.setPaymentInfo(5000, '', null, 3);
  const form = await request(app).get('/register');
  assert.match(form.text, /Your payment will be due 3 days after your membership is approved\. Please visit your account page after approval to view your group membership fee invoice\./);
  assert.equal(membershipHandbook.paymentDueMessage(1).startsWith('Your payment will be due 1 day after'), true);
});

test('the boot update sets 3 days and drops the old "Please make your payment" text', async () => {
  await db.prepare("DELETE FROM app_settings WHERE key = 'membership_payment_due_wording_v1'").run();
  await membershipHandbook.setPaymentInfo(5000, 'Please make your payment to the treasurer.', null, 30);
  assert.equal(await membershipHandbook.applyPaymentDueWordingOnce(), true);
  const info = await membershipHandbook.getPaymentInfo();
  assert.equal(info.dueDays, 3);
  assert.equal(info.instructions, '');
  assert.equal(await membershipHandbook.applyPaymentDueWordingOnce(), false);
});

test('Quick Links no longer list the admin Membership Form; + Add Member opens it', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const links = await request(app).get('/main-admin/quick-links').set('Cookie', cookie);
  assert.equal(links.status, 200);
  assert.doesNotMatch(links.text, /href="\/membership"/);
  const members = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.match(members.text, /href="\/main-admin\/members\/new">\+ Add Member/);
});
