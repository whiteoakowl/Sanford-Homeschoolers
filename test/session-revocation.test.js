// Security (ACC-019, ACC-023): a member who is archived loses access on
// their next click (their records stay), and changing a password signs
// out every other device signed in to that account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `session-revocation-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

let n = 0;
async function parentAccount() {
  n += 1;
  const email = `revoke-${n}@example.com`;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES (?, ?, 'parent', ?, 1) RETURNING id").get(`Revoke Parent ${n}`, `revoke-${n}`, email)).id;
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(memberId, email, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) SELECT ?, id FROM roles WHERE key = 'parent'").run(accountId);
  return { email, memberId, accountId };
}

async function signIn(email, password = 'testpassword123') {
  const res = await request(app).post('/login').type('form').send({ email, password });
  return { res, cookie: res.headers['set-cookie'] };
}

const signedIn = async (cookie) => (await request(app).get('/parent').set('Cookie', cookie)).status === 200;

test('changing a password signs out the other devices, not this one', async () => {
  const { email } = await parentAccount();
  const phone = (await signIn(email)).cookie;
  const laptop = (await signIn(email)).cookie;
  assert.ok(await signedIn(phone));
  assert.ok(await signedIn(laptop));

  const page = await request(app).get('/change-password').set('Cookie', laptop);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const changed = await request(app).post('/change-password').set('Cookie', laptop).type('form')
    .send({ _csrf: csrf, password: 'A-new-password-9', confirmPassword: 'A-new-password-9' });
  assert.equal(changed.status, 302);

  assert.ok(await signedIn(laptop), 'the device that changed it stays signed in');
  assert.equal(await signedIn(phone), false, 'the other device is signed out');
  assert.ok(await signedIn((await signIn(email, 'A-new-password-9')).cookie), 'the new password works');
});

test('archiving a member ends their access at once and keeps their records', async () => {
  const { email, memberId } = await parentAccount();
  const { cookie } = await signIn(email);
  assert.ok(await signedIn(cookie));

  await db.prepare('UPDATE members SET active = 0, archived_at = now_text() WHERE id = ?').run(memberId);
  assert.equal(await signedIn(cookie), false, 'the open session stops working on the next click');
  const again = await signIn(email);
  assert.match(again.res.text, /no longer active/);
  assert.ok(await db.prepare('SELECT id FROM members WHERE id = ?').get(memberId), 'the member record is kept');

  await db.prepare('UPDATE members SET active = 1, archived_at = NULL WHERE id = ?').run(memberId);
  assert.ok(await signedIn((await signIn(email)).cookie), 'unarchiving restores access');
});
