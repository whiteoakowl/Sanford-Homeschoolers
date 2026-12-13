// Parent Portal > Name Tags: a "Name tag style" dropdown offers the
// co-op's own name tag plus six personal themed tags titled with the
// family's Family School Management school name (utils/personalNameTags.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `personal-name-tags-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `personal-name-tags-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { THEME_KEYS, renderPersonalTag, schoolNameFor, schoolYearLabel, schoolLines } = require('../utils/personalNameTags');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

let cookie;
let parentId;
let studentId;
let familyId;

async function csrf() {
  const page = await request(app).get('/parent/name-tags').set('Cookie', cookie);
  return /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
}

async function print(fields) {
  const token = await csrf();
  return request(app)
    .post('/parent/name-tags/print')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: token, ...fields });
}

test('setup: a family with a parent account, a student and a school name', async () => {
  familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Larkspur Family') RETURNING id").get()).id;
  parentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES ('Jo Larkspur', '734201', '734201', 'parent', ?, 1, 1) RETURNING id").get(familyId)).id;
  studentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, active) VALUES ('Mia Larkspur', '734202', '734202', 'student', ?, '3rd', 1) RETURNING id").get(familyId)).id;
  const { hashPassword } = require('../utils/portalAuth');
  const accountId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'jo.larkspur@example.com', ?, 'active', now_text()) RETURNING id").get(parentId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(accountId);
  const login = await request(app).post('/login').type('form').send({ email: 'jo.larkspur@example.com', password: 'testpassword123', next: '/parent' });
  cookie = login.headers['set-cookie'];
  await db.prepare("INSERT INTO family_school_settings (family_id, school_name) VALUES (?, 'Larkspur Hill Academy')").run(familyId);
});

test('the Name Tags page offers the co-op tag first, then each personal theme', async () => {
  const res = await request(app).get('/parent/name-tags').set('Cookie', cookie);
  assert.equal(res.status, 200);
  const select = /<select[^>]*name="style"[\s\S]*?<\/select>/.exec(res.text);
  assert.ok(select, 'a style dropdown is on the page');
  const values = [...select[0].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ['coop'].concat(THEME_KEYS));
  assert.match(select[0], /Co-op Name Tag/);
  assert.equal(THEME_KEYS.length, 6);
  assert.match(res.text, /Larkspur Hill Academy/);
});

test('printing a personal style puts the school name, grade, year and barcode on the tag', async () => {
  const res = await print({ style: 'starry', memberIds: [String(studentId)] });
  assert.equal(res.status, 200);
  assert.match(res.text, />Larkspur</); assert.match(res.text, />Hill Academy</);
  const badge = res.text.slice(res.text.indexOf('name-tag-themes/starry.svg'));
  assert.doesNotMatch(badge.slice(0, badge.indexOf('data-barcode-value')), /Sanford|Co-op/i);
  assert.match(res.text, /3rd Grade/);
  assert.ok(res.text.includes(schoolYearLabel(new Date().toISOString().slice(0, 10))));
  assert.match(res.text, /data-barcode-value="734202"/);
  assert.match(res.text, /name-tag-themes\/starry\.svg/);
  assert.match(res.text, /name-tag-themes\/starry-front\.svg/);
});

test('a personal style can print with the schedule on the back', async () => {
  const res = await print({ style: 'forest', memberIds: [String(parentId)], includeSchedule: '1' });
  assert.equal(res.status, 200);
  assert.match(res.text, /Front &(amp;)? Back/);
  assert.match(res.text, /name-tag-themes\/forest\.svg/);
  assert.match(res.text, />Larkspur</); assert.match(res.text, />Hill Academy</);
});

test('the co-op style is unchanged and never uses theme artwork', async () => {
  const res = await print({ style: 'coop', memberIds: [String(parentId)] });
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /name-tag-themes\//);
  const noStyle = await print({ memberIds: [String(parentId)] });
  assert.doesNotMatch(noStyle.text, /name-tag-themes\//);
});

test('without a school name the tag falls back to the family name', () => {
  assert.equal(schoolNameFor(null, 'Larkspur Family'), 'Larkspur Family Homeschool');
  assert.equal(schoolNameFor({ school_name: '  ' }, 'Larkspur'), 'Larkspur Family Homeschool');
  assert.equal(schoolNameFor({ school_name: 'Oak Academy' }, 'Larkspur'), 'Oak Academy');
  const tag = renderPersonalTag('meadow', { name: 'Jo Larkspur', member_type: 'parent', member_code: '734201' }, { schoolName: 'Oak Academy' });
  assert.match(tag.html, /Parent/);
  assert.match(tag.html, /JL/, 'initials stand in when there is no photo');
});

test('school year turns over in August', () => {
  assert.equal(schoolYearLabel('2026-07-31'), '2025–2026');
  assert.equal(schoolYearLabel('2026-08-01'), '2026–2027');
});

test('school names break into short lines, at most three', () => {
  assert.deepEqual(schoolLines('Sanford Homeschoolers Co-op'), ['Sanford', 'Homeschoolers', 'Co-op']);
  assert.deepEqual(schoolLines('Larkspur Hill Academy'), ['Larkspur', 'Hill Academy']);
  assert.equal(schoolLines('Oak Academy'), 'Oak Academy');
});

test('every theme has its artwork files', () => {
  for (const key of THEME_KEYS) {
    for (const file of [`${key}.svg`, `${key}-front.svg`]) {
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'img', 'name-tag-themes', file)), file);
    }
  }
});
