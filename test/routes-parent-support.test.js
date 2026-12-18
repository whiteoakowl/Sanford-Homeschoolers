// A real bug report: "Website feedback and support form. The drop down
// says support twice." The public website's Contact Messages type was
// showing up as a second "Support" choice (routes/parent-support.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `parent-support-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `parent-support-test-uploads-${process.pid}`);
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
  const familyId = (await db.prepare(`INSERT INTO families (name) VALUES ('Support Family ${counter}') RETURNING id`).get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, 'parent', ?, 1) RETURNING id").get(`Support Parent ${counter}`, `support-parent-${counter}`, familyId)).id;
  const email = `support-parent-${counter}@example.com`;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(memberId, email, hashPassword('testpassword123'))).id;
  const roleId = (await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get()).id;
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, roleId);
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/parent').set('Cookie', cookie);
  return { accountId, cookie, csrfToken: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}


test('the Type drop down lists Feedback and Support once each', async () => {
  const parent = await parentAccount();
  const page = await request(app).get('/parent/support').set('Cookie', parent.cookie);
  assert.equal(page.status, 200);
  const select = /<select name="requestType"[^>]*>([\s\S]*?)<\/select>/.exec(page.text)[1];
  const labels = [...select.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(labels, [['feedback', 'Feedback/Ideas'], ['support', 'Support/Issues']]);
});

test('a support request still sends, and the contact-message type cannot be sent from this form', async () => {
  const parent = await parentAccount();
  const ok = await request(app)
    .post(`/parent/support?_csrf=${encodeURIComponent(parent.csrfToken)}`)
    .set('Cookie', parent.cookie)
    .field('requestType', 'support')
    .field('subject', 'Login trouble')
    .field('message', 'I cannot see my class.');
  assert.equal(ok.status, 302);
  const saved = await db.prepare("SELECT * FROM support_requests WHERE subject = 'Login trouble'").get();
  assert.equal(saved.request_type, 'support');

  const contact = await request(app)
    .post(`/parent/support?_csrf=${encodeURIComponent(parent.csrfToken)}`)
    .set('Cookie', parent.cookie)
    .field('requestType', 'contact')
    .field('subject', 'Sneaky')
    .field('message', 'x');
  assert.equal(contact.status, 400);
  assert.equal(await db.prepare("SELECT * FROM support_requests WHERE subject = 'Sneaky'").get(), undefined);
});
