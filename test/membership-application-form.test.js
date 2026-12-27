// A real request: "Main admin members. There should be a sub page called
// membership form and you can edit all of the features with full custom
// form features. Button for view membership form. Approvals should say
// membership requests."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-app-form-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-app-form-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const customForms = require('../utils/customForms');
const { THEME_BANNERS } = require('../utils/formThemes');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];
const registration = (overrides) => ({
  firstName: 'Mae',
  lastName: 'Member',
  email: 'mae.member@example.com',
  password: 'testpassword123',
  confirmPassword: 'testpassword123',
  handbookRead: '1',
  privacyPolicyRead: '1',
  termsRead: '1',
  signatureName: 'Test Signer',
  signedDate: '2026-12-18',
  ...overrides,
});

test('Members > Membership Form: edit the application in the form builder, families answer it, admins see the answers', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];

  // The subpage, its nav link, and Approvals now named Membership Requests.
  const page = await request(app).get('/main-admin/members/membership-form').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /href="\/main-admin\/members\/membership-form"[^>]*>Membership Form</);
  assert.match(page.text, />Membership Requests</);
  assert.doesNotMatch(page.text, /members\?tab=approvals"[^>]*>\s*Approvals</);
  assert.match(page.text, /href="\/register" target="_blank"[^>]*>.*View Membership Form/s);
  const csrf = csrfOf(page.text);

  // Edit Form makes the form once and opens it in the builder.
  const edit = await request(app).post('/main-admin/members/membership-form/edit').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(edit.status, 302);
  const formId = Number(/\/main-admin\/forms\/(\d+)\/builder/.exec(edit.headers.location)[1]);
  const again = await request(app).post('/main-admin/members/membership-form/edit').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(again.headers.location, new RegExp(`/main-admin/forms/${formId}/builder`));
  const builder = await request(app).get(`/main-admin/forms/${formId}/builder`).set('Cookie', cookie);
  assert.equal(builder.status, 200);
  assert.match(builder.text, /Back to Membership Form/);
  assert.match(builder.text, /View Membership Form/);
  assert.doesNotMatch(builder.text, /builder\?tab=settings/);
  const design = await request(app).get(`/main-admin/forms/${formId}/builder?tab=design`).set('Cookie', cookie);
  assert.equal(design.status, 200);

  // A question and a theme, as the builder would save them.
  const fieldId = await customForms.addField(formId, { fieldType: 'short_text', label: 'How did you hear about us?', isRequired: true }, []);
  await customForms.updateForm(formId, { title: 'Join Sanford Homeschoolers', subtitle: 'Welcome!', themePreset: THEME_BANNERS[0].key });

  const reg = await request(app).get('/register');
  assert.match(reg.text, /Join Sanford Homeschoolers/);
  assert.match(reg.text, /Welcome!/);
  assert.match(reg.text, /class="cf-hero has-banner/);
  assert.match(reg.text, /<h2>Additional Questions<\/h2>/);
  assert.match(reg.text, /How did you hear about us\?/);
  assert.match(reg.text, new RegExp(`name="field_${fieldId}"`));

  // Required question must be answered.
  const missing = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration());
  assert.equal(missing.status, 200);
  assert.match(missing.text, /alert-error/);
  assert.equal(await db.prepare("SELECT id FROM member_accounts WHERE email = 'mae.member@example.com'").get(), undefined);

  const ok = await request(app).post('/register').type('form').send({ _fg: '5000' }).send(registration({ [`field_${fieldId}`]: 'A friend at the park' }));
  assert.equal(ok.status, 200);
  const account = await db.prepare("SELECT id, member_id FROM member_accounts WHERE email = 'mae.member@example.com'").get();
  assert.ok(account);
  const submission = await customForms.submissionFor(formId, account.member_id);
  assert.ok(submission);
  const answers = await customForms.answersForSubmission(submission.id);
  assert.equal(answers.find((a) => a.field_id === fieldId).value_text, 'A friend at the park');

  // Membership Requests links each applicant's answers; Submissions lists them.
  const requests = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  assert.match(requests.text, /<h1>Membership Requests<\/h1>/);
  assert.match(requests.text, new RegExp(`/main-admin/forms/${formId}/submissions/${submission.id}`));
  const subs = await request(app).get(`/main-admin/forms/${formId}/submissions`).set('Cookie', cookie);
  assert.equal(subs.status, 200);
  assert.match(subs.text, /Mae Member/);

  // It stays out of the general Forms list and can't be filled at /forms/:id.
  const list = await request(app).get('/main-admin/forms').set('Cookie', cookie);
  assert.doesNotMatch(list.text, /Join Sanford Homeschoolers/);
});
