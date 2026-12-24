const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `family-help-email-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `family-help-email-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');
const { hashPassword } = require('../utils/portalAuth');

const sent = [];
const realSend = emailProvider.send;
emailProvider.send = async (to, subject, body) => {
  sent.push({ to, subject, body });
  return { status: 'sent', detail: null };
};
test.before(() => app.ready);
test.after(() => {
  emailProvider.send = realSend;
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});
const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('main admin can set a family help email, and a family help request is emailed there', async () => {
  const adminLogin = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const adminCookie = adminLogin.headers['set-cookie'];
  const notices = await request(app).get('/main-admin/notifications').set('Cookie', adminCookie);
  assert.equal(notices.status, 200);
  assert.match(notices.text, /Family help requests/);
  assert.match(notices.text, /Parent Portal Family Help form/);

  const saved = await request(app).post('/main-admin/notifications/admin-email/familyHelp').type('form').set('Cookie', adminCookie)
    .send({ _csrf: csrfOf(notices.text), emails: 'helpers@example.com' });
  assert.equal(saved.status, 302);
  const after = await request(app).get('/main-admin/notifications').set('Cookie', adminCookie);
  assert.match(after.text, /helpers@example\.com/);

  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Help Family') RETURNING id").get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Help Parent', 'help-parent-1', 'parent', ?, 1) RETURNING id").get(familyId)).id;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'help-parent@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  const roleId = (await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get()).id;
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, roleId);
  const login = await request(app).post('/login').type('form').send({ email: 'help-parent@example.com', password: 'testpassword123', next: '/parent' });
  const cookie = login.headers['set-cookie'];
  const home = await request(app).get('/parent').set('Cookie', cookie);

  sent.length = 0;
  const res = await request(app)
    .post(`/parent/support/family-help?_csrf=${encodeURIComponent(csrfOf(home.text))}`)
    .set('Cookie', cookie)
    .field('subject', 'Rides')
    .field('message', 'Could use rides to co-op next week.');
  assert.equal(res.status, 302);
  const mail = sent.find((m) => m.to === 'helpers@example.com');
  assert.ok(mail, `expected an email to helpers@example.com, got ${JSON.stringify(sent.map((m) => m.to))}`);
  assert.equal(mail.subject, 'Family help request: Rides');
  assert.match(mail.body, /Help Parent sent a family help request/);
  assert.match(mail.body, /Could use rides to co-op next week\./);
});
