// The Canva-style Design Studio (views/partials/design-studio.ejs,
// public/js/design-studio.js) replaced the two older editors on every
// Design page. These checks cover that each page serves the studio with the
// right designs, and that the new design effects saved from it print the
// same way they look on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `design-studio-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `design-studio-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const Render = require('../public/js/name-tag-render-core');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function login() {
  const res = await request(app)
    .post('/login')
    .type('form')
    .send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  return res.headers['set-cookie'];
}

function csrfFrom(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

function optionValues(html) {
  const select = /<select class="ds-doc-select" id="ds-doc-select">([\s\S]*?)<\/select>/.exec(html);
  assert.ok(select, 'the studio has its design picker');
  return Array.from(select[1].matchAll(/<option value="([^"]+)"/g)).map((m) => m[1]);
}

for (const url of ['/main-admin/name-tags?tab=design', '/admin/design?tab=design']) {
  test(`${url} serves the Design Studio for every design`, async () => {
    const cookie = await login();
    const res = await request(app).get(url).set('Cookie', cookie);
    assert.equal(res.status, 200);
    assert.match(res.text, /id="design-studio"/);
    assert.match(res.text, /\/js\/design-studio\.js/);
    assert.match(res.text, /\/css\/design-studio\.css/);
    assert.match(res.text, /fonts\.googleapis\.com\/css2\?family=/, 'design fonts are loaded');
    assert.deepEqual(optionValues(res.text), ['student', 'parent', 'admin', 'scheduleCard', 'setupCleanup', 'custom']);
    assert.match(res.text, /Admin Name Tag/);
    assert.match(res.text, /id="name-tag-data"/);
    assert.match(res.text, /id="schedule-card-data"/);
    // The old editors are gone from the Design tab.
    assert.doesNotMatch(res.text, /name-tag-editor\.js|schedule-card-editor\.js|id="name-tag-canvas"/);
    assert.doesNotMatch(res.text, /data-explicit/);
  });
}

test('a ?type= link opens that design and wins over the last one used', async () => {
  const cookie = await login();
  const res = await request(app).get('/main-admin/name-tags?tab=design&type=scheduleCard').set('Cookie', cookie);
  assert.equal(res.status, 200);
  assert.match(res.text, /data-initial="scheduleCard" data-explicit=1/);
  assert.match(res.text, /<option value="scheduleCard" selected>/);
});

test('Co-op Name Tags page serves the studio for the three member name tags', async () => {
  const cookie = await login();
  const res = await request(app).get('/admin/name-tag?tab=design').set('Cookie', cookie);
  assert.equal(res.status, 200);
  assert.deepEqual(optionValues(res.text), ['student', 'parent', 'admin']);
  assert.match(res.text, /\/js\/design-studio\.js/);
  assert.doesNotMatch(res.text, /id="name-tag-canvas"/);
});

test('effects saved from the studio come through on the printed name tag', async () => {
  const cookie = await login();
  const page = await request(app).get('/main-admin/name-tags?tab=design').set('Cookie', cookie);
  const csrf = csrfFrom(page.text);
  const layout = {
    background: '#ffffff',
    backgroundGradient: { from: '#2e6da4', to: '#79baec', angle: 135 },
    elements: [
      { id: 'n', type: 'text', field: 'name', x: 10, y: 10, width: 300, height: 50, fontSize: 30, fontFamily: 'Lobster', color: '#ffffff', outline: { width: 2, color: '#1c2530' }, shadow: { x: 2, y: 2, blur: 4, color: 'rgba(0,0,0,0.4)' } },
      { id: 's', type: 'shape', shapeType: 'circle', x: 20, y: 100, width: 60, height: 60, fill: '#ff0000', fillGradient: { from: '#ff0000', to: '#0000ff', angle: 90 }, flipH: true },
      { id: 'h', type: 'text', field: 'gradeLevel', x: 10, y: 170, width: 200, height: 30, fontSize: 14, hidden: true },
    ],
  };
  const save = await request(app)
    .post('/main-admin/name-tags/template/student')
    .set('Cookie', cookie)
    .set('X-CSRF-Token', csrf)
    .send({ layout });
  assert.equal(save.status, 200);
  assert.equal(save.body.ok, true);

  const { lastInsertRowid: memberId } = await db
    .prepare("INSERT INTO members (name, barcode, member_type, grade_level) VALUES ('Studio Kid', 'Studio Kid', 'student', '3rd Grade')")
    .run();
  const print = await request(app)
    .post('/main-admin/name-tags/print')
    .set('Cookie', cookie)
    .type('form')
    .send({ memberIds: String(memberId), _csrf: csrf });
  assert.equal(print.status, 200);
  assert.match(print.text, />Studio<\/span>.*>Kid</, 'the name prints (split onto two lines)');
  assert.match(print.text, /linear-gradient\(135deg, #2e6da4 0%, #79baec 100%\)/, 'background gradient prints');
  assert.match(print.text, /-webkit-text-stroke:2px #1c2530/, 'text outline prints');
  assert.match(print.text, /linearGradient id="grad-s"/, 'shape gradient prints');
  assert.match(print.text, /scaleX\(-1\)/, 'flip prints');
  assert.match(print.text, /family=Lobster/, 'the chosen font is loaded on the print page');
  assert.doesNotMatch(print.text, /3rd Grade/, 'hidden elements do not print');
});

test('renderer refuses colors that could break out of the style attribute', () => {
  assert.equal(Render.safeColor('red;background:url(x)', '#000'), '#000');
  assert.equal(Render.safeColor('#abc', '#000'), '#abc');
  assert.equal(Render.safeColor('rgba(1, 2, 3, 0.5)', '#000'), 'rgba(1, 2, 3, 0.5)');
  const html = Render.renderElement(
    { id: 't', type: 'text', text: 'Hi', x: 0, y: 0, width: 10, height: 10, color: '"><script>alert(1)</script>' },
    {}
  );
  assert.doesNotMatch(html, /<script>/);
});
