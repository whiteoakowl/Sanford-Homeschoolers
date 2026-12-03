// A real bug report: "While in main admin portal, I click the settings
// button and it goes to family school management portal and settings. It
// should stay in main admin portal and settings." An account that is
// also a parent used to get Parent Portal's menu (and gear) on the shared
// My Profile page opened from Main Admin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `main-admin-shared-pages-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `main-admin-shared-pages-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const gearOf = (html) => /href="([^"]*)"[^>]*>\s*<svg class="icon"><use href="#icon-gear"/.exec(html)[1];

test('My Profile opened from Main Admin keeps the Main Admin menu and gear, even across its tabs, for an account that is also a parent', async () => {
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Dual') RETURNING id").get()).id;
  const mid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Dual Admin', 'dual-a', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'dual-admin@example.com', ?, 'active', now_text()) RETURNING id").get(mid, hashPassword('testpassword123'))).id;
  for (const key of ['main_admin', 'parent']) await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = ?))').run(acct, key);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'dual-admin@example.com', password: 'testpassword123' });

  const home = await agent.get('/main-admin');
  assert.match(home.text, /href="\/portal\/profile\?portal=main_admin"/, 'Main Admin\'s My Profile link says where it came from');

  const profile = await agent.get('/portal/profile?portal=main_admin');
  assert.match(gearOf(profile.text), /^\/main-admin\/settings/);
  const tab = await agent.get('/portal/profile?tab=schedules');
  assert.match(gearOf(tab.text), /^\/main-admin\/settings/, 'a tab without ?portal= keeps Main Admin');

  // Coming from Parent Portal instead still shows Parent Portal.
  const fromParent = await agent.get('/portal/profile?portal=parent');
  assert.match(gearOf(fromParent.text), /^\/parent\/family-school\/settings-hub/);
});
