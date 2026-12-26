// A real request: "Website should offer app download upon first sign in"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `app-install-offer-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `app-install-offer-test-uploads-${process.pid}`);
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
const { generateMemberCode } = require('../utils/members');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});


const { hashPassword } = require('../utils/portalAuth');

async function newAccount(email) {
  const code = await generateMemberCode();
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Install Offer Parent', ?, ?, 'parent', 1) RETURNING id").get(code, code)).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())").run(memberId, email, hashPassword('testpassword123'));
}

async function login(email) {
  const res = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  assert.equal(res.status, 302);
  return res.headers['set-cookie'];
}

const OFFER = /<meta name="offer-app-install" content="1" \/>/;

test('first sign-in offers the app once; later pages and sign-ins do not', async () => {
  await newAccount('install-offer@example.com');
  const cookie = await login('install-offer@example.com');
  // A background fetch (no text/html Accept) doesn't use it up.
  const bg = await request(app).get('/parent').set('Cookie', cookie).set('Accept', '*/*');
  assert.doesNotMatch(bg.text, OFFER);
  // background-save.js's redirect-follow fetch doesn't use it up either.
  const bgSave = await request(app).get('/parent').set('Cookie', cookie).set('Accept', 'text/html').set('X-Background-Save', '1');
  assert.doesNotMatch(bgSave.text, OFFER);
  const cors = await request(app).get('/parent').set('Cookie', cookie).set('Accept', 'text/html').set('Sec-Fetch-Mode', 'cors');
  assert.doesNotMatch(cors.text, OFFER);
  const first = await request(app).get('/parent').set('Cookie', cookie).set('Accept', 'text/html').set('Sec-Fetch-Mode', 'navigate');
  assert.equal(first.status, 200);
  assert.match(first.text, OFFER);
  assert.match(first.text, /src="\/js\/pwa\.js"/);
  const second = await request(app).get('/parent').set('Cookie', cookie).set('Accept', 'text/html');
  assert.doesNotMatch(second.text, OFFER);

  const again = await login('install-offer@example.com');
  const page = await request(app).get('/parent').set('Cookie', again).set('Accept', 'text/html');
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, OFFER);
});

test('pwa.js builds the Get the App popup from the meta tag', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'pwa.js'), 'utf8');
  assert.match(js, /meta\[name="offer-app-install"\]/);
  assert.match(js, /Get the App/);
  assert.match(js, /Add to Home Screen/);
  assert.match(js, /\/portal\/install-app/);
});
