// A real request: "Add one for refund policy with checkbox and link.
// Refund policy card under admin settings to upload a file or type one
// with full editing settings."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `refund-policy-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `refund-policy-test-uploads-${process.pid}`);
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
  firstName: 'Rita',
  lastName: 'Refund',
  email: 'rita.refund@example.com',
  password: 'testpassword123',
  confirmPassword: 'testpassword123',
  handbookRead: '1',
  privacyPolicyRead: '1',
  termsRead: '1',
  signatureName: 'Test Signer',
  signedDate: '2026-12-18',
  ...overrides,
});

test('no refund policy posted: the application does not ask for it', async () => {
  const res = await request(app).get('/register');
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /refundPolicyRead/);
});

test('Members > Settings > Refund Policy: typed text and an uploaded file, then a required checkbox with a link on the application', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const hub = await request(app).get('/main-admin/members?tab=settings').set('Cookie', cookie);
  assert.match(hub.text, /settingsTab=refund-policy/);
  const page = await request(app).get('/main-admin/members?tab=settings&settingsTab=refund-policy').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /forum-editor-toolbar|data-forum-editor/);
  const csrf = csrfOf(page.text);

  const saved = await request(app).post('/main-admin/members/settings/refund-policy').set('Cookie', cookie).type('form').send({ _csrf: csrf, refundPolicyHtml: '<p><strong>No refunds</strong> after the first week.</p><script>x</script>' });
  assert.equal(saved.status, 302);
  const html = await membershipHandbook.getRefundPolicyHtml();
  assert.match(html, /<strong>No refunds<\/strong>/);
  assert.doesNotMatch(html, /<script/);

  const reg = await request(app).get('/register');
  assert.match(reg.text, /<h2>Refund Policy<\/h2>/);
  assert.match(reg.text, /name="refundPolicyRead" id="refund-policy-read-checkbox" value="1" required/);
  assert.match(reg.text, /href="\/membership-refund-policy" target="_blank">Read the Refund Policy</);
  const pub = await request(app).get('/membership-refund-policy');
  assert.equal(pub.status, 200);
  assert.match(pub.text, /No refunds/);

  // Must be checked to submit.
  const before = Number((await db.prepare('SELECT COUNT(*) AS c FROM member_accounts').get()).c);
  const rejected = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration());
  assert.match(rejected.text, /agree to the Refund Policy/);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS c FROM member_accounts').get()).c), before);
  const ok = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration({ refundPolicyRead: '1' }));
  assert.ok(ok.status === 302 || ok.status === 200);
  assert.ok(Number((await db.prepare('SELECT COUNT(*) AS c FROM member_accounts').get()).c) > before);

  // Upload a file; with no typed text the link opens the file.
  const up = await request(app).post('/main-admin/members/settings/refund-policy/file').set('Cookie', cookie).set('x-csrf-token', csrf).field('_csrf', csrf).attach('file', Buffer.from('%PDF-1.4 refund'), { filename: 'refunds.pdf', contentType: 'application/pdf' });
  assert.equal(up.status, 302);
  assert.match(decodeURIComponent(up.headers.location), /Refund Policy file uploaded/);
  assert.equal((await membershipHandbook.getRefundPolicyFile()).originalName, 'refunds.pdf');
  const file = await request(app).get('/membership-refund-policy-file');
  assert.equal(file.status, 200);
  await membershipHandbook.setRefundPolicyHtml('');
  assert.match((await request(app).get('/register')).text, /href="\/membership-refund-policy-file" target="_blank">Read the Refund Policy</);

  const del = await request(app).post('/main-admin/members/settings/refund-policy/file/delete').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(del.status, 302);
  assert.equal(await membershipHandbook.getRefundPolicyFile(), null);
  assert.doesNotMatch((await request(app).get('/register')).text, /refundPolicyRead/);
});
