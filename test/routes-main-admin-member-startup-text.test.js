// A real request (temporary, for launch): "Add a temporary button on the
// member page in main admin portal called member startup. This will show
// a pop up of a text message that reads log into our new website using
// the information below. It will include the parent's email address and
// the password: changeme123. This will send a text to all parents."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-startup-text-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `member-startup-text-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.TELNYX_API_KEY = 'test-key';
process.env.TELNYX_FROM_NUMBER = '+15555550123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');

const sent = [];
let savedFetch;
test.before(async () => {
  await app.ready;
  savedFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('telnyx')) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ data: { id: 'msg_test' } }) };
    }
    return savedFetch(url, opts);
  };
});
test.after(() => {
  global.fetch = savedFetch;
  fs.rmSync(testDbPath, { force: true });
});

async function parent(name, email, phone, password) {
  const id = (await db.prepare("INSERT INTO members (name, barcode, member_type, phone, active) VALUES (?, ?, 'parent', ?, 1) RETURNING id").get(name, name.replace(/\W/g, ''), phone)).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())").run(id, email, hashPassword(password));
  return id;
}

test('Member Startup texts each parent their own email and changeme123, skipping changed passwords and missing phones', async () => {
  await parent('Pam Parent', 'pam@example.com', '555-201-0001', 'changeme123');
  await parent('Pete Parent', 'pete@example.com', '555-201-0002', 'changeme123');
  await parent('Cara Changed', 'cara@example.com', '555-201-0003', 'myownpassword1');
  await parent('Nora NoPhone', 'nora@example.com', null, 'changeme123');
  await db.prepare("INSERT INTO members (name, barcode, member_type, phone, active) VALUES ('Kid', 'kid1', 'student', '555-201-0009', 1)").run();

  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  const page = await admin.get('/main-admin/members');
  assert.match(page.text, /data-member-startup-open>Member Startup<\/button>/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];

  const preview = await admin.post('/main-admin/members/startup-text/preview').set('Host', 'sanfordhomeschoolers.com').set('X-CSRF-Token', csrf).type('form').send({ _csrf: csrf });
  assert.equal(preview.body.ok, true);
  assert.match(preview.body.sample, /^Log into our new website using the information below\./);
  assert.match(preview.body.sample, /Password: changeme123/);
  // "Member startup button text will also include the site web address."
  assert.match(preview.body.sample, /\nwww\.sanfordhomeschoolers\.com\n/);

  let offset = 0;
  const results = [];
  for (;;) {
    const res = await admin.post('/main-admin/members/startup-text/send').set('Host', 'sanfordhomeschoolers.com').set('X-CSRF-Token', csrf).type('form').send({ _csrf: csrf, offset: String(offset) });
    results.push(...res.body.results);
    offset = res.body.nextOffset;
    if (res.body.done) break;
  }
  const texts = sent.map((m) => m.text);
  assert.equal(sent.length, 2, 'only the two parents still on changeme123 with a phone');
  assert.ok(texts.some((t) => t.includes('Email: pam@example.com') && t.includes('Password: changeme123')));
  assert.ok(texts.some((t) => t.includes('Email: pete@example.com')));
  assert.ok(texts.every((t) => t.length <= 160));
  assert.ok(texts.every((t) => t.includes('\nwww.sanfordhomeschoolers.com\n')), 'every text has the web address');
  assert.deepEqual(sent.map((m) => m.to).sort(), ['+15552010001', '+15552010002']);
  assert.match(JSON.stringify(results), /Cara Changed","status":"skipped","detail":"Already changed their password/);
  assert.match(JSON.stringify(results), /Nora NoPhone","status":"skipped","detail":"No phone number on file/);
});
