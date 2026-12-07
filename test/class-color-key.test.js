// A real request: "Be able to create a color key on the class schedule
// page. This will also show up in print. Colors should match the colors
// available for classes."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `class-color-key-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `class-color-key-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const { COLOR_PALETTE } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Co-op Admin names class colors; the key shows under the grid and on the print', async () => {
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const page = await admin.get('/admin/schedule?tab=monday');
  assert.equal(page.status, 200);
  assert.match(page.text, /id="color-key-dialog-monday"/);
  // Every class color is offered, in the class color order.
  for (const c of COLOR_PALETTE) assert.match(page.text, new RegExp(`background: ${c};`));

  const saved = await admin.post('/admin/class-schedule/color-key').type('form').send({ _csrf: csrfOf(page.text), back: '/admin/schedule?tab=monday', label_0: 'Art', label_5: 'Science' });
  assert.equal(saved.status, 302);
  assert.match(saved.headers.location, /^\/admin\/schedule\?tab=monday&notice=/);

  const after = await admin.get('/admin/schedule?tab=monday');
  const key = /<div class="class-color-key"[\s\S]*?<\/div>/.exec(after.text)[0];
  assert.match(key, new RegExp(`background: ${COLOR_PALETTE[0]};"></span>Art`));
  assert.match(key, new RegExp(`background: ${COLOR_PALETTE[5]};"></span>Science`));
  assert.doesNotMatch(key, new RegExp(COLOR_PALETTE[1]));

  const print = await admin.get('/admin/class-schedule/monday/print');
  assert.match(print.text, /class="class-color-key"[\s\S]*Art[\s\S]*Science/);
});

// A real request: "Class schedule should show the color key on the page
// on all portals and printing."
test('every portal class schedule page and print shows the color key', () => {
  const fs = require('fs');
  const path = require('path');
  for (const view of ['parent-classes', 'student-classes', 'student-classes-print', 'teacher-classes', 'teacher-classes-print']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'views', `${view}.ejs`), 'utf8');
    assert.match(src, /include\('partials\/class-color-key'/, `${view} should include the color key`);
  }
});

// A real request: "Be able to change the order of the color key. Drag and
// drop like the class schedule grid."
test('the color key keeps the dragged order', async () => {
  const { saveColorKey, colorKeyEntries, colorKeyRows } = require('../utils/classColorKey');
  await saveColorKey(COLOR_PALETTE, { label_0: 'First', label_2: 'Second', label_4: 'Third', order: '4,2,0' });
  assert.deepEqual((await colorKeyEntries(COLOR_PALETTE)).map((e) => e.label), ['Third', 'Second', 'First']);
  const rows = await colorKeyRows(COLOR_PALETTE);
  assert.equal(rows.length, COLOR_PALETTE.length);
  assert.deepEqual(rows.slice(0, 4).map((r) => r.index), [4, 2, 0, 1]);
  // A save without an order (no script) leaves the order alone.
  await saveColorKey(COLOR_PALETTE, { label_0: 'First', label_2: 'Second', label_4: 'Third' });
  assert.deepEqual((await colorKeyEntries(COLOR_PALETTE)).map((e) => e.label), ['Third', 'Second', 'First']);
});
