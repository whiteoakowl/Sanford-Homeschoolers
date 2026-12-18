// A real request: "When you click on admins in settings then click on each
// admin position, it should show the member and contact information for
// that member and the ability to add another member. Adding an email for
// the contact email for contact admins is not saving."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admins-position-window-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admins-position-window-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('a position window lists its members with saved contact info, saves a contact email without re-picking, and adds another member', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  const { lastInsertRowid: positionId } = await db.prepare("INSERT INTO admin_positions (title) VALUES ('Window Treasurer')").run();
  const add = async (name, email, phone) =>
    (await db.prepare("INSERT INTO members (name, barcode, member_type, email, phone, active) VALUES (?, ?, 'parent', ?, ?, 1)").run(name, name, email, phone)).lastInsertRowid;
  const firstId = await add('Wendy Window', 'wendy@example.com', '555-111-2222');
  const secondId = await add('Walt Window', 'walt@example.com', '555-333-4444');
  await db.prepare('INSERT INTO member_admin_positions (member_id, admin_position_id) VALUES (?, ?)').run(firstId, positionId);

  let page = await request(app).get('/main-admin/admins').set('Cookie', cookie);
  assert.equal(page.status, 200);
  const dialog = page.text.slice(page.text.indexOf(`id="edit-position-dialog-${positionId}"`));
  assert.match(dialog, /<legend>Wendy Window<\/legend>/);
  assert.match(dialog, /name="holderEmail" value="wendy@example.com"/);
  assert.match(dialog, /name="holderPhone" value="555-111-2222"/);
  assert.match(dialog, /Add Another Member/);
  assert.match(page.text, new RegExp(`value="${secondId}" data-email="walt@example.com" data-phone="555-333-4444"`));

  const res = await request(app)
    .post(`/main-admin/admins/positions/${positionId}/update`)
    .set('Cookie', cookie)
    .type('form')
    .send({
      _csrf: csrfOf(page.text),
      holderId: String(firstId),
      holderEmail: 'wendy@example.com',
      holderPhone: '555-111-2222',
      positionContactEmail: 'treasurer@example.com',
      memberId: String(secondId),
      email: '',
      phone: '',
    });
  assert.equal(res.status, 200);

  const saved = await db.prepare('SELECT contact_email FROM admin_positions WHERE id = ?').get(positionId);
  assert.equal(saved.contact_email, 'treasurer@example.com', 'one Contact Email for the whole position');
  assert.ok(await db.prepare('SELECT 1 FROM member_admin_positions WHERE member_id = ? AND admin_position_id = ?').get(secondId, positionId), 'the second member was added');
  const walt = await db.prepare('SELECT email, phone FROM members WHERE id = ?').get(secondId);
  assert.deepEqual({ ...walt }, { email: 'walt@example.com', phone: '555-333-4444' }, 'blank boxes left the added member\'s own email/phone alone');

  page = await request(app).get('/main-admin/admins').set('Cookie', cookie);
  const after = page.text.slice(page.text.indexOf(`id="edit-position-dialog-${positionId}"`));
  assert.match(after, /name="positionContactEmail" value="treasurer@example.com"/, 'the saved contact email shows when the window is reopened');
  assert.doesNotMatch(after, /holderContactEmail/, 'no per-member contact email box');
  assert.match(after, /<legend>Walt Window<\/legend>/);
});
