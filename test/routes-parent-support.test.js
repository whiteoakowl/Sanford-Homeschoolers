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

// A real request: "Add a family help request form, admins have it under
// the support tab. Link is on parent portal dashboard on the forms card,
// it will look like the website feedback and support button and sit just
// above that button. On admin side there will be a button to edit the
// form. Should include all custom form features on the site."
test('Family Help Request: dashboard link above Feedback, custom fields, admin log and Edit Form', async () => {
  const parent = await parentAccount();
  const home = await request(app).get('/parent').set('Cookie', parent.cookie);
  const helpAt = home.text.indexOf('href="/parent/support/family-help"');
  const feedbackAt = home.text.indexOf('href="/parent/support"');
  assert.ok(helpAt > 0 && helpAt < feedbackAt, 'family help link sits just above the feedback button');
  assert.match(home.text, /class="parent-home-cta parent-home-cta-outline-blue" href="\/parent\/support\/family-help"/);

  // Not an option on the Feedback/Support form.
  const supportPage = await request(app).get('/parent/support').set('Cookie', parent.cookie);
  assert.doesNotMatch(supportPage.text, /value="family_help"/);

  // Admin creates the form and adds a custom field.
  const admin = await loginAsMainAdmin();
  const log = await request(app).get('/main-admin/support/family-help').set('Cookie', admin.cookie);
  assert.equal(log.status, 200);
  assert.match(log.text, /\+ Create Form/);
  const created = await request(app).post('/main-admin/support/family_help/form').type('form').set('Cookie', admin.cookie).send({ _csrf: admin.csrfToken });
  assert.equal(created.status, 302);
  const formId = Number(/\/main-admin\/forms\/(\d+)\/builder/.exec(created.headers.location)[1]);
  const customForms = require('../utils/customForms');
  const fieldId = await customForms.addField(formId, { fieldType: 'short_text', label: 'Best time to call', isRequired: true });
  const again = await request(app).get('/main-admin/support/family-help').set('Cookie', admin.cookie);
  assert.match(again.text, /Edit Form/);

  const page = await request(app).get('/parent/support/family-help').set('Cookie', parent.cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Best time to call/);

  const missing = await request(app)
    .post(`/parent/support/family-help?_csrf=${encodeURIComponent(parent.csrfToken)}`)
    .set('Cookie', parent.cookie)
    .field('subject', 'Meals')
    .field('message', 'New baby, could use meals.');
  assert.equal(missing.status, 400);

  const ok = await request(app)
    .post(`/parent/support/family-help?_csrf=${encodeURIComponent(parent.csrfToken)}`)
    .set('Cookie', parent.cookie)
    .field('subject', 'Meals')
    .field('message', 'New baby, could use meals.')
    .field(`field_${fieldId}`, 'Evenings');
  assert.equal(ok.status, 302);
  const saved = await db.prepare("SELECT * FROM support_requests WHERE subject = 'Meals'").get();
  assert.equal(saved.request_type, 'family_help');
  assert.match(saved.extra_answers_json, /Evenings/);

  const logged = await request(app).get('/main-admin/support/family-help').set('Cookie', admin.cookie);
  assert.match(logged.text, /New baby, could use meals\./);
  assert.match(logged.text, /Evenings/);
});
