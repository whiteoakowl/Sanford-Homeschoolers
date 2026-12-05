// A real request: "When an email is update on a member profile the
// account log in email should automatically change as well." Saving a
// new email on a member's profile moves their login email with it
// (utils/portalAuth.js syncLoginEmail), and a profile email another
// login already uses is refused instead of silently splitting the two.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `login-email-sync-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `login-email-sync-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function memberWithLogin(name, email) {
  const { lastInsertRowid: id } = await db.prepare("INSERT INTO members (name, barcode, member_type, email) VALUES (?, ?, 'parent', ?)").run(name, name, email);
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, ?, 'active')").run(id, email, hashPassword('testpassword123'));
  return id;
}

test('Main Admin: changing a member profile email changes their login email', async () => {
  const id = await memberWithLogin('Email Sync Parent', 'old.sync@example.com');
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get(`/main-admin/members/${id}/edit`).set('Cookie', cookie);
  const res = await request(app)
    .post(`/main-admin/members/${id}/edit`)
    .set('Cookie', cookie)
    .type('form')
    .send({ name: 'Email Sync Parent', memberType: 'parent', email: 'new.sync@example.com', _csrf: extractCsrf(page.text) });
  assert.equal(res.status, 302);
  assert.doesNotMatch(res.headers.location, /error=/);
  const account = await db.prepare('SELECT email FROM member_accounts WHERE member_id = ?').get(id);
  assert.equal(account.email, 'new.sync@example.com');

  // The member can now log in with the new email.
  const relogin = await request(app).post('/login').type('form').send({ email: 'new.sync@example.com', password: 'testpassword123' });
  assert.equal(relogin.status, 302);
  assert.doesNotMatch(relogin.headers.location, /login/);
});

test('Main Admin: an email another login already uses is refused and nothing changes', async () => {
  const id = await memberWithLogin('Clash Parent', 'clash.mine@example.com');
  await memberWithLogin('Clash Other', 'clash.taken@example.com');
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get(`/main-admin/members/${id}/edit`).set('Cookie', cookie);
  const res = await request(app)
    .post(`/main-admin/members/${id}/edit`)
    .set('Cookie', cookie)
    .type('form')
    .send({ name: 'Clash Parent', memberType: 'parent', email: 'clash.taken@example.com', _csrf: extractCsrf(page.text) });
  assert.match(res.headers.location, /error=/);
  assert.equal((await db.prepare('SELECT email FROM member_accounts WHERE member_id = ?').get(id)).email, 'clash.mine@example.com');
  assert.equal((await db.prepare('SELECT email FROM members WHERE id = ?').get(id)).email, 'clash.mine@example.com');
});

test('a member editing their own profile email changes their login email', async () => {
  const id = await memberWithLogin('Self Sync Parent', 'self.old@example.com');
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  const acct = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(id);
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(acct.id, role.id);
  const login = await request(app).post('/login').type('form').send({ email: 'self.old@example.com', password: 'testpassword123' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get('/portal/profile/edit').set('Cookie', cookie);
  assert.equal(page.status, 200);
  const action = /<form[^>]*method="POST"[^>]*action="([^"]*profile[^"]*)"/i.exec(page.text);
  const res = await request(app)
    .post(action ? action[1].replace(/&amp;/g, '&') : '/portal/profile/edit')
    .set('Cookie', cookie)
    .type('form')
    .send({ name: 'Self Sync Parent', email: 'self.new@example.com', _csrf: extractCsrf(page.text) });
  assert.equal(res.status, 302);
  assert.equal((await db.prepare('SELECT email FROM member_accounts WHERE member_id = ?').get(id)).email, 'self.new@example.com');
});
