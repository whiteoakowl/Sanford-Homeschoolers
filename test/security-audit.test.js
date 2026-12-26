// Security audit fixes - a real request: "Audit this website ... Make
// sure they are top of the line and secure. To keep all customers safe."
// 1. Signing in with the shared default password forces a new password.
// 2. Errors are saved for Main Admin -> Settings -> Error Log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `security-audit-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ENFORCE_PASSWORD_CHANGE = '1';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { logError } = require('../utils/logger');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

function cookieOf(res, prev) {
  return res.headers['set-cookie'] || prev;
}

test('the default password must be changed before anything else', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  assert.equal(login.status, 302);
  assert.match(login.headers.location, /^\/change-password\?next=%2Fmain-admin/);
  let cookie = cookieOf(login);

  // Every other page sends them back to the change-password page.
  const blocked = await request(app).get('/main-admin').set('Cookie', cookie);
  assert.equal(blocked.status, 302);
  assert.equal(blocked.headers.location, '/change-password');

  const page = await request(app).get('/change-password?next=/main-admin').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /signed in with the default password/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  cookie = cookieOf(page, cookie);

  const same = await request(app).post('/change-password').set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, next: '/main-admin', password: 'changeme123', confirmPassword: 'changeme123' });
  assert.match(same.text, /not the default one/);

  const mismatch = await request(app).post('/change-password').set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, next: '/main-admin', password: 'A-better-pass-42', confirmPassword: 'different-42' });
  assert.match(mismatch.text, /don(&#39;|')t match/);

  const ok = await request(app).post('/change-password').set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, next: '/main-admin', password: 'A-better-pass-42', confirmPassword: 'A-better-pass-42' });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.location, '/main-admin');

  const after = await request(app).get('/main-admin').set('Cookie', cookie);
  assert.equal(after.status, 200);

  // The new password works and the old one doesn't.
  const oldLogin = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  assert.notEqual(oldLogin.headers.location, '/change-password?next=%2Fportal');
  const newLogin = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'A-better-pass-42', next: '/main-admin' });
  assert.equal(newLogin.headers.location, '/main-admin');

  // The Error Log page lists saved errors.
  logError('GET /some/page', new Error('Something broke for the audit test'));
  for (let i = 0; i < 50; i++) {
    const row = await db.prepare("SELECT 1 AS ok FROM error_events WHERE message = 'Something broke for the audit test'").get();
    if (row) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const log = await request(app).get('/main-admin/settings/error-log').set('Cookie', cookieOf(newLogin));
  assert.equal(log.status, 200);
  assert.match(log.text, /Something broke for the audit test/);
  assert.match(log.text, /GET \/some\/page/);
});
