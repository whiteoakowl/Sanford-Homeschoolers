// A real request: "Make sure class rosters have the email and text column
// in co-op admin portal as well. Text icon should be a mobile phone."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-class-roster-contact-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admin-class-roster-contact-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.EMAIL_FROM = 'hello@coop.test';
process.env.TELNYX_API_KEY = 'test-key';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, setEnrollment } = require('../utils/classSchedule');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
const emailProvider = require('../utils/emailProvider');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Co-op Admin class rosters have Email/Text columns (phone icon) that message the picked students\' parents with a chosen From', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const classId = await createClass({ day: 'monday', hourPosition: 1, className: 'Admin Contact Class', room: 'Room 1' });
  await db.prepare("INSERT INTO admin_positions (title, contact_email) VALUES ('Roster President', 'president@coop.test')").run();
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Roster Fam') RETURNING id").get()).id;
  const pc = await generateMemberCode();
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, email, is_primary_parent, active) VALUES ('Pat Parent', ?, ?, 'parent', ?, 'pat@example.com', 1, 1) RETURNING id").get(pc, pc, familyId)).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'pat@example.com', ?, 'active', now_text())").run(parentId, hashPassword('testpassword123'));
  const kc = await generateMemberCode();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES ('Kit Kid', ?, ?, 'student', ?, 1) RETURNING id").get(kc, kc, familyId)).id;
  await setEnrollment(classId, [kid]);

  for (const url of [`/admin/class-schedule/classes/${classId}/manage?tab=attendance`, `/admin/rosters?tab=class-${classId}`]) {
    const page = await request(app).get(url).set('Cookie', cookie);
    assert.equal(page.status, 200, url);
    assert.match(page.text, /data-contact-send="email"/, url);
    assert.match(page.text, /data-contact-send="text"[^>]*><svg class="icon"><use href="#icon-smartphone"\/>/, url);
    assert.match(page.text, new RegExp(`data-contact-pick="email" value="${kid}"`), url);
    assert.match(page.text, new RegExp(`data-contact-base="/admin/class-schedule/classes/${classId}"`), url);
    assert.match(page.text, /name="fromEmail"/, url);
  }

  const page = await request(app).get(`/admin/class-schedule/classes/${classId}/manage?tab=attendance`).set('Cookie', cookie);
  const info = await request(app).get(`/admin/class-schedule/classes/${classId}/students/${kid}/info`).set('Cookie', cookie);
  assert.equal(info.status, 200);
  assert.match(info.text, /Pat Parent/);

  const sent = [];
  const real = emailProvider.send;
  emailProvider.send = async (to, subject, message, opts) => {
    sent.push({ to, opts });
    return { status: 'sent' };
  };
  try {
    const res = await request(app)
      .post(`/admin/class-schedule/classes/${classId}/message`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfOf(page.text))
      .set('Accept', 'application/json')
      .type('form')
      .send({ channel: 'email', subject: 'Field trip', body: 'Bring a lunch', studentIds: String(kid), fromEmail: 'president@coop.test', replyTo: 'president@coop.test' });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.ok, true);
  } finally {
    emailProvider.send = real;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'pat@example.com');
  assert.equal(sent[0].opts.from, 'president@coop.test');
  assert.equal(sent[0].opts.replyTo, 'president@coop.test');
});

test('attendance totals render as one row of P, L, A and No Show', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
  assert.match(css, /\.roster-row-total \{ display: inline-flex;/);
});
