// Real reports (screenshots): the paid-invoice notification showed its
// email's raw HTML code; the Notifications page put "Notifications" in the
// orange bar (instead of the member's portal) and added its own odd
// Notifications/Preferences tabs to the bottom bar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `notif-portal-title-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `notif-portal-title-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { notify } = require('../utils/notifications');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('a notification from an email shows formatted, and shared pages keep the member\'s portal in the top bar', async () => {
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Np') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Nora Parent', 'NP1', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'np@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  await notify(acct, 'email_campaign', { title: 'Payment Received - Paid Invoice SH-000001', body: '<p>Thank you!</p><table><tr><td>Status</td><td><strong>PAID</strong></td></tr></table><script>alert(1)</script>', forceEmail: false });
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'np@example.com', password: 'testpassword123' });

  const page = await agent.get('/notifications');
  assert.equal(page.status, 200);
  assert.match(page.text, /<p>Thank you!<\/p><table>/);
  assert.doesNotMatch(page.text, /&lt;p&gt;Thank you/);
  assert.doesNotMatch(page.text, /<script>alert\(1\)<\/script>/);
  assert.match(page.text, /<p class="portal-nav-title">Parent Portal<\/p>/);
  assert.doesNotMatch(page.text, /href="\/notifications\/preferences"[^>]*>[\s\S]{0,200}Preferences<\/span>/, 'no stray Preferences tab');
});
