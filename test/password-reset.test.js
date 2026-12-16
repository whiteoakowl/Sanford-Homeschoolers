// A real request: "Add the password reset." Forgot password emails a
// one-time link; the link sets a new password and then stops working.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `password-reset-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `password-reset-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');

const sent = [];
const realSend = emailProvider.send;
emailProvider.send = async (to, subject, body) => {
  sent.push({ to, subject, body });
  return { status: 'sent', detail: null };
};
test.after(() => { emailProvider.send = realSend; });
test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const EMAIL = 'mainadmin@coop.local';
const tokenFrom = (body) => /reset-password\?token=([A-Za-z0-9_%-]+)/.exec(body)[1];

test('login page links to Forgot password', async () => {
  const res = await request(app).get('/login');
  assert.match(res.text, /href="\/forgot-password"[^>]*>Forgot password\?</);
  const form = await request(app).get('/forgot-password');
  assert.equal(form.status, 200);
  assert.match(form.text, /action="\/forgot-password"/);
});

test('unknown email shows the same notice and sends nothing', async () => {
  sent.length = 0;
  const res = await request(app).post('/forgot-password').type('form').send({ email: 'nobody@example.com' });
  assert.equal(res.status, 200);
  assert.match(res.text, /If that email belongs to a member account/);
  assert.equal(sent.length, 0);
});

test('request, reset, log in with the new password; the link then stops working', async () => {
  sent.length = 0;
  const res = await request(app).post('/forgot-password').type('form').send({ email: EMAIL.toUpperCase() });
  assert.match(res.text, /If that email belongs to a member account/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, EMAIL);
  assert.equal(sent[0].subject, 'Reset your password');
  const token = decodeURIComponent(tokenFrom(sent[0].body));

  const page = await request(app).get('/reset-password?token=' + encodeURIComponent(token));
  assert.match(page.text, /name="confirmPassword"/);

  const mismatch = await request(app).post('/reset-password').type('form').send({ token, password: 'newpass123', confirmPassword: 'other1234' });
  assert.match(mismatch.text, /don&#39;t match/);
  const short = await request(app).post('/reset-password').type('form').send({ token, password: 'short', confirmPassword: 'short' });
  assert.match(short.text, /at least 8 characters/);

  const ok = await request(app).post('/reset-password').type('form').send({ token, password: 'newpass123', confirmPassword: 'newpass123' });
  assert.equal(ok.status, 302);
  assert.match(ok.headers.location, /^\/login\?notice=/);

  const oldLogin = await request(app).post('/login').type('form').send({ email: EMAIL, password: 'changeme123' });
  assert.match(oldLogin.text, /Incorrect email or password/);
  const newLogin = await request(app).post('/login').type('form').send({ email: EMAIL, password: 'newpass123' });
  assert.equal(newLogin.status, 302);

  const reused = await request(app).get('/reset-password?token=' + encodeURIComponent(token));
  assert.match(reused.text, /invalid or has expired/);
  assert.doesNotMatch(reused.text, /name="confirmPassword"/);
});

test('a newer request cancels the older link, and expired links fail', async () => {
  sent.length = 0;
  await request(app).post('/forgot-password').type('form').send({ email: EMAIL });
  await request(app).post('/forgot-password').type('form').send({ email: EMAIL });
  assert.equal(sent.length, 2);
  const first = decodeURIComponent(tokenFrom(sent[0].body));
  const second = decodeURIComponent(tokenFrom(sent[1].body));
  assert.match((await request(app).get('/reset-password?token=' + encodeURIComponent(first))).text, /invalid or has expired/);
  assert.match((await request(app).get('/reset-password?token=' + encodeURIComponent(second))).text, /name="confirmPassword"/);

  await db.prepare("UPDATE password_reset_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE used_at IS NULL").run();
  const expired = await request(app).post('/reset-password').type('form').send({ token: second, password: 'another123', confirmPassword: 'another123' });
  assert.match(expired.text, /invalid or has expired/);
});
