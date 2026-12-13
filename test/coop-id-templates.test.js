// Co-op ID name tag templates (public/js/coop-id-templates.js): six
// designs in the admin Design Studio's Templates panel - three landscape,
// three portrait - with the barcode centered under the member's info.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `coop-id-templates-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `coop-id-templates-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const Render = require('../public/js/name-tag-render-core');
const CoopIdTemplates = require('../public/js/coop-id-templates');
const { badgeDataForMembers, badgeDataForMember } = require('../utils/nameTagData');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const center = (el) => el.x + el.width / 2;

test('six designs: three landscape and three portrait, each with its artwork', () => {
  const designs = CoopIdTemplates.DESIGNS;
  assert.equal(designs.length, 6);
  assert.equal(designs.filter((d) => d.portrait).length, 3);
  for (const d of designs) {
    const layout = CoopIdTemplates.build(d.key, 'student');
    assert.equal(layout.orientation === 'portrait', !!d.portrait, d.key);
    const art = layout.elements.find((e) => e.id === 'coop-art');
    assert.ok(art.locked, `${d.key} artwork is locked`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', art.src)), art.src);
  }
});

test('the barcode is centered under the name, pill and school year', () => {
  for (const d of CoopIdTemplates.DESIGNS) {
    for (const type of ['student', 'parent', 'admin']) {
      const els = CoopIdTemplates.build(d.key, type).elements;
      const byId = (id) => els.find((e) => e.id === id);
      const barcode = byId('coop-barcode');
      for (const id of ['coop-name', 'coop-pill', 'coop-year']) {
        assert.ok(Math.abs(center(byId(id)) - center(barcode)) <= 1, `${d.key}/${type}: ${id} centered over the barcode`);
        assert.ok(byId(id).y < barcode.y, `${d.key}/${type}: barcode sits under ${id}`);
      }
    }
  }
});

test('the designs say Sanford Homeschoolers, not "Co-op"', () => {
  for (const d of CoopIdTemplates.DESIGNS) {
    const texts = CoopIdTemplates.build(d.key, 'student').elements.filter((e) => e.field === 'custom').map((e) => e.text);
    assert.ok(texts.includes('Sanford Homeschoolers'), d.key);
    assert.ok(texts.every((t) => !/co-op/i.test(t)), d.key);
  }
});

test('the pill shows the grade, "Parent" or the admin position', () => {
  const pill = (type) => CoopIdTemplates.build('swoosh', type).elements.find((e) => e.id === 'coop-pill-text');
  assert.equal(pill('student').field, 'gradeLine');
  assert.equal(pill('admin').field, 'positionLine');
  assert.equal(pill('parent').text, 'Parent');
});

test('a portrait layout prints turned to fit the usual badge box', () => {
  const portrait = CoopIdTemplates.build('laurel', 'student');
  const html = Render.renderBadgeLayout(portrait, { fullName: 'Mia Lark', barcodeValue: '123456' });
  assert.match(html, /class="badge-portrait"[^>]*left:60px; top:-60px; width:216px; height:336px; transform:rotate\(-90deg\)/);
  const landscape = CoopIdTemplates.build('swoosh', 'student');
  const plain = Render.renderBadgeLayout(landscape, {});
  assert.doesNotMatch(plain, /badge-portrait/);
  assert.equal(plain, Render.renderBadgeElements(landscape.elements, {}));
});

test("a photo element shows the member's own photo, and nothing without one", () => {
  const el = { id: 'p', type: 'image', field: 'photo', x: 0, y: 0, width: 10, height: 10, fit: 'cover' };
  assert.match(Render.renderElement(el, { photo: '/uploads/members/a.jpg' }), /<img src="\/uploads\/members\/a\.jpg"/);
  assert.doesNotMatch(Render.renderElement(el, {}), /<img/);
});

let studentId;
let adminId;

test('badge data has the one-line name, grade, position and school year', async () => {
  studentId = (await db.prepare("INSERT INTO members (name, barcode, member_type, grade_level) VALUES ('Mia Lark', 'coopid-mia', 'student', '3rd') RETURNING id").get()).id;
  adminId = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Sam Lead', 'coopid-sam', 'admin') RETURNING id").get()).id;
  const members = await db.prepare('SELECT * FROM members WHERE id IN (?, ?)').all(studentId, adminId);
  const data = await badgeDataForMembers(members);
  assert.equal(data[studentId].fullName, 'Mia Lark');
  assert.equal(data[studentId].gradeLine, '3rd Grade');
  assert.match(data[studentId].schoolYear, /^\d{4} – \d{4}$/);
  assert.equal(data[studentId].photo, '');
  assert.equal(data[adminId].positionLine, '');
  const single = await badgeDataForMember(members.find((m) => m.id === studentId));
  assert.equal(single.gradeLine, '3rd Grade');
});

async function login() {
  const res = await request(app)
    .post('/login')
    .type('form')
    .send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  return res.headers['set-cookie'];
}

test('a saved portrait template prints turned, with the member filled in', async () => {
  const cookie = await login();
  const page = await request(app).get('/main-admin/name-tags').set('Cookie', cookie);
  assert.match(page.text, /\/js\/coop-id-templates\.js/, 'the designer loads the co-op ID templates');
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const save = await request(app)
    .post('/main-admin/name-tags/template/student')
    .set('Cookie', cookie)
    .set('X-CSRF-Token', csrf)
    .send({ layout: CoopIdTemplates.build('crystals', 'student') });
  assert.equal(save.status, 200);
  const print = await request(app)
    .post('/main-admin/name-tags/print')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: csrf, memberIds: [String(studentId)] });
  assert.equal(print.status, 200);
  assert.match(print.text, /class="badge-portrait"/);
  assert.match(print.text, />Mia Lark</);
  assert.match(print.text, />3rd Grade</);
  assert.match(print.text, /name-tag-templates\/crystals\.svg/);
  assert.match(print.text, /data-barcode-value="coopid-mia"/);
});
