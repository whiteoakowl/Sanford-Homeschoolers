// A real report: a spam membership request couldn't be denied (its long
// name pushed the buttons off the phone screen) and showed up on member
// pages. "When people request membership they should not be able to log
// in to the website until their membership is approved. They will not
// have access to anything until membership is approved."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-pending-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-pending-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const SPAM = '* * * SCAM SERVICE 24/7: https://example.invalid/ * * * hs=cbd4a92748787115341abf33aef99xxx*';

async function adminCookie() {
  const res = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  return res.headers['set-cookie'];
}

function registration(email, firstName) {
  return {
    firstName,
    lastName: 'Applicant',
    email,
    password: 'testpassword123',
    confirmPassword: 'testpassword123',
    handbookRead: '1',
    privacyPolicyRead: '1',
    termsRead: '1',
    signatureName: 'Test Signer',
    signedDate: '2026-12-21',
  };
}

test('a membership request is hidden everywhere and cannot log in until approved', async () => {
  const reg = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration('pending.family@example.com', 'Penny'));
  assert.match(reg.text, /Registration Submitted/);
  const member = await db.prepare("SELECT * FROM members WHERE email = 'pending.family@example.com'").get();
  assert.equal(Number(member.active), 0);
  assert.equal(member.pending_approval, true);

  const login = await request(app).post('/login').type('form').send({ email: 'pending.family@example.com', password: 'testpassword123' });
  assert.match(login.text, /awaiting admin approval/);
  const portal = await request(app).get('/portal').set('Cookie', login.headers['set-cookie'] || []);
  assert.equal(portal.status, 302, 'no portal without approval');

  const cookie = await adminCookie();
  const members = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.doesNotMatch(members.text, /Penny Applicant/, 'not on the Members list');
  const archive = await request(app).get('/main-admin/members?tab=archive').set('Cookie', cookie);
  assert.doesNotMatch(archive.text, /Penny Applicant/, 'not under Archive either');
  const schedules = await request(app).get('/admin/schedule?tab=members').set('Cookie', cookie);
  assert.doesNotMatch(schedules.text, /Penny Applicant/, 'not on Member Schedules');
  const requests = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(requests.text, /Penny Applicant/, 'only under Membership Requests');
  const edit = await request(app).get(`/main-admin/members/${member.id}/edit`).set('Cookie', cookie);
  assert.equal(edit.status, 200, 'the admin can still open their form from the request');

  const account = await db.prepare("SELECT id FROM member_accounts WHERE email = 'pending.family@example.com'").get();
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(requests.text)[1];
  await request(app).post(`/main-admin/members/approvals/${account.id}/approve`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  const approved = await db.prepare('SELECT active, pending_approval FROM members WHERE id = ?').get(member.id);
  assert.equal(Number(approved.active), 1);
  assert.equal(approved.pending_approval, false);
  const after = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.match(after.text, /Penny Applicant/, 'a member once approved');
  const ok = await request(app).post('/login').type('form').send({ email: 'pending.family@example.com', password: 'testpassword123' });
  assert.equal(ok.status, 302, 'and can log in');
});

test('a request with a very long name keeps Approve, Deny and Delete on screen, and Deny works', async () => {
  await request(app).post('/register').type('form').send({ _fg: '5000' }).send({ ...registration('spam@example.com', SPAM) });
  const cookie = await adminCookie();
  // The web link in the name puts it in Spam (utils/spamGuard.js); "Not
  // spam" moves it to the review list, where the long name must not push
  // the buttons off screen.
  const spamRow = await db.prepare("SELECT id, spam_reason FROM member_accounts WHERE email = 'spam@example.com'").get();
  assert.match(spamRow.spam_reason, /Web link in the name/);
  let page = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(page.text, /Spam \(1\)/);
  const csrf0 = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  await request(app).post(`/main-admin/members/approvals/${spamRow.id}/not-spam`).set('Cookie', cookie).type('form').send({ _csrf: csrf0 });
  page = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(page.text, /class="roster-table condensed-table approvals-table"/);
  assert.match(page.text, /data-label="Primary Parent"/);
  const account = await db.prepare("SELECT id FROM member_accounts WHERE email = 'spam@example.com'").get();
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const deny = await request(app).post(`/main-admin/members/approvals/${account.id}/deny`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(deny.status, 302);
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(account.id)).status, 'denied');
  const members = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.doesNotMatch(members.text, /SCAM SERVICE/, 'a denied request never becomes a member');
  const archive = await request(app).get('/main-admin/members?tab=archive').set('Cookie', cookie);
  assert.doesNotMatch(archive.text, /SCAM SERVICE/);
});
