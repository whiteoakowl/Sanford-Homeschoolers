// A real request: "Submit an event button should go to a page that is
// still in the portal with dashboard menu and back button to go back to
// the event calendar, warning that changes won't be saved."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `events-submit-in-portal-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `events-submit-in-portal-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('Submit an Event opens inside Parent Portal with a Back to Event Calendar link that warns about unsaved changes', async () => {
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, is_primary_parent, active) VALUES ('Sub Parent', 'sub-p', 'parent', 1, 1) RETURNING id").get()).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'sub@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'sub@example.com', password: 'testpassword123' });

  const cal = await agent.get('/events?view=calendar&portal=parent');
  assert.match(cal.text, /href="\/events\/submit\?portal=parent">\+ Submit an Event<\/a>/);

  const page = await agent.get('/events/submit?portal=parent');
  assert.equal(page.status, 200);
  assert.match(page.text, /PARENT PORTAL|Parent Portal/, 'the portal menu');
  assert.doesNotMatch(page.text, /<header class="site-header">/, 'not the plain public header');
  assert.match(page.text, /<a href="\/events\?view=calendar&amp;portal=parent" data-leave-warning>&larr; Back to Event Calendar<\/a>/);
  assert.match(page.text, /data-unsaved-form/);
  assert.match(page.text, /<input type="hidden" name="portal" value="parent" \/>/);
  assert.match(page.text, /src="\/js\/unsaved-leave-warning\.js(?:\?v=[0-9a-f]+)?"/);
});

// A real request: "All parent portal subpages should have back buttons."
test('Parent Portal pages load the Back link script (it adds "Back" on every subpage)', async () => {
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'sub@example.com', password: 'testpassword123' });
  const docs = await agent.get('/parent/documents');
  assert.match(docs.text, /<script src="\/js\/portal-back-link\.js(?:\?v=[0-9a-f]+)?" data-home="\/parent" defer><\/script>/);
  const fs2 = await agent.get('/parent/family-school');
  assert.match(fs2.text, /portal-back-link\.js(?:\?v=[0-9a-f]+)?" data-home="\/parent\/family-school"/);
});

// A real request: "Students should not have an add event button on the
// event calendar page."
test('Student Portal Event Calendar has no Submit an Event button, and a student-only account cannot open the submit page', async () => {
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, is_primary_parent, active) VALUES ('Sub Student', 'sub-s', 'student', 0, 1) RETURNING id").get()).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'sub-student@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'student'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'sub-student@example.com', password: 'testpassword123' });

  const cal = await agent.get('/events?view=calendar&portal=student');
  assert.equal(cal.status, 200);
  assert.doesNotMatch(cal.text, /Submit an Event/);
  assert.match(cal.text, /My Event Registrations/);

  const page = await agent.get('/events/submit?portal=student');
  assert.equal(page.status, 302);
  assert.equal(page.headers.location, '/events?view=calendar&portal=student');
});
