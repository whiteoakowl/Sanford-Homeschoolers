// Coverage for the Approval/Denial letters' rich-text editor - a real
// request: "approval and denial messages should have the same text
// editing icons we added to other chat boxes." routes/main-admin-
// members.js's POST /settings/letters/:kind now sanitizes the body as
// HTML (utils/sanitizeHtml.js's sanitizePostBody) instead of just
// trimming plain text, and utils/membershipApprovals.js's sendLetter
// converts any still-plain-text legacy body to HTML paragraphs so a
// letter saved before this change still displays with its paragraph
// breaks intact in the recipient's Notification Center.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-letters-richtext-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-letters-richtext-test-uploads-${process.pid}`);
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
const membershipApprovals = require('../utils/membershipApprovals');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/members?tab=settings').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text) };
}

test('POST /main-admin/members/settings/letters/approval sanitizes rich-text HTML into the stored template', async () => {
  const { cookie, csrfToken } = await loginAsMainAdmin();
  const res = await request(app)
    .post('/main-admin/members/settings/letters/approval')
    .set('Cookie', cookie)
    .type('form')
    .send({ subject: 'Welcome!', body: '<p>Hi {{name}}, <strong>welcome</strong>!</p><script>alert(1)</script>', _csrf: csrfToken });
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /notice=/);

  const templates = await membershipApprovals.getLetterTemplates();
  assert.match(templates.approval.body, /<strong>welcome<\/strong>/);
  assert.doesNotMatch(templates.approval.body, /<script>/);

  const settingsPage = await request(app).get('/main-admin/members?tab=settings&settingsTab=approval-denial').set('Cookie', cookie);
  assert.match(settingsPage.text, /<strong>welcome<\/strong>/);
});

test('a legacy plain-text letter body still shows its paragraph breaks in the recipient Notification Center', async () => {
  await db.prepare("UPDATE membership_letter_templates SET body = ? WHERE kind = 'approval'").run('Hi {{name}},\n\nWelcome aboard!\n\nSee you soon.');

  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('RichTextLetterFamily') RETURNING id").get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Letter Recipient', 'letter-recipient', 'parent', ?) RETURNING id").get(familyId)).id;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, 'letter-recipient@example.com', ?, 'pending') RETURNING id")
      .get(memberId, hashPassword('testpassword123'))
  ).id;

  await membershipApprovals.approveRequest(accountId, null);

  const loginRes = await request(app).post('/login').type('form').send({ email: 'letter-recipient@example.com', password: 'testpassword123', next: '/notifications' });
  const cookie = loginRes.headers['set-cookie'];
  const notificationsPage = await request(app).get('/notifications').set('Cookie', cookie);
  assert.match(notificationsPage.text, /<p>Hi Letter Recipient,<\/p>/);
  assert.match(notificationsPage.text, /<p>Welcome aboard!<\/p>/);
});

// A real request: "When membership is approved member receive an email
// confirmation. When denied as well."
test('approving and denying a membership request each email the applicant', async () => {
  const emailProvider = require('../utils/emailProvider');
  const realSend = emailProvider.send;
  const realConfigured = emailProvider.isConfigured;
  const sent = [];
  emailProvider.send = async (to, subject) => {
    sent.push({ to, subject });
    return { status: 'sent', detail: null };
  };
  try {
    const mk = async (name, email) => {
      const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES (?, ?, 'parent', 1) RETURNING id").get(name, 'MA-' + email)).id;
      return (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, ?, 'pending') RETURNING id").get(memberId, email, hashPassword('testpassword123'))).id;
    };
    const approveId = await mk('Abby Approve', 'abby-approve@example.com');
    const denyId = await mk('Dana Deny', 'dana-deny@example.com');
    await membershipApprovals.approveRequest(approveId, null);
    await membershipApprovals.denyRequest(denyId);
    assert.ok(sent.some((m) => m.to === 'abby-approve@example.com'), 'approval emailed');
    assert.ok(sent.some((m) => m.to === 'dana-deny@example.com'), 'denial emailed');

    // Even with the letter templates blanked out, a default letter still goes.
    await db.prepare("UPDATE membership_letter_templates SET subject = '', body = ''").run();
    const approve2 = await mk('Ben Blank', 'ben-blank@example.com');
    await membershipApprovals.approveRequest(approve2, null);
    const blank = sent.find((m) => m.to === 'ben-blank@example.com');
    assert.ok(blank, 'default approval emailed');
    assert.equal(blank.subject, 'Your membership is approved');
  } finally {
    emailProvider.send = realSend;
    emailProvider.isConfigured = realConfigured;
  }
});

// A real report: "Subject and body are both required is what it says
// when I try to save membership approval and denial letters." The
// letter's hidden body field is only filled by the browser's formatting
// editor; when that never ran, the save posted an empty body and was
// refused. The field now starts with the saved letter, and an empty
// body keeps the saved letter instead of rejecting the save.
test('saving a letter with an empty body keeps the saved letter text and still saves the subject', async () => {
  const { cookie, csrfToken } = await loginAsMainAdmin();
  await request(app)
    .post('/main-admin/members/settings/letters/denial')
    .set('Cookie', cookie)
    .type('form')
    .send({ subject: 'Sorry', body: '<p>We are full this semester.</p>', _csrf: csrfToken });

  const res = await request(app)
    .post('/main-admin/members/settings/letters/denial')
    .set('Cookie', cookie)
    .type('form')
    .send({ subject: 'Update on your request', body: '', _csrf: csrfToken });
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /notice=/);
  const templates = await membershipApprovals.getLetterTemplates();
  assert.equal(templates.denial.subject, 'Update on your request');
  assert.match(templates.denial.body, /We are full this semester\./);

  const page = await request(app).get('/main-admin/members?tab=settings&settingsTab=approval-denial').set('Cookie', cookie);
  assert.match(page.text, /name="body" data-forum-body-input data-letter-body-input value="&lt;p&gt;We are full this semester\.&lt;\/p&gt;"/);
});
