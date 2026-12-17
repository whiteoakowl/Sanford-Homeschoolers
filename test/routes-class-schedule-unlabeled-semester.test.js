// Real requests: "If copying or duplicating a class it should become an
// entirely new class not attached to the old one", then "Just add a
// dropdown in the semester picker on class co-op page for un labeled
// classes. When duplicating a class make sure it asks for which
// semester/day to add it to."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `class-unlabeled-semester-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `class-unlabeled-semester-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, roomGridForDay, createClassSchedule } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const namesIn = (grid) => grid.rows.flatMap((r) => r.cells.flatMap((c) => c.classes.map((cls) => cls.class_name)));

test('a semester grid shows only its own classes; unlabeled ones get their own picker choice; Duplicate asks where', async () => {
  const { lastInsertRowid: springId } = await db.prepare("INSERT INTO semesters (title) VALUES ('Spring Pick')").run();
  await createClassSchedule({ title: 'Spring Pick Monday', dayOfWeek: 'monday', semesterId: springId });
  const springClass = await createClass({ day: 'monday', hourPosition: 1, className: 'Spring Only Class', room: 'House 1', semesterId: springId });
  await createClass({ day: 'monday', hourPosition: 2, className: 'Unlabeled Class', room: 'House 1', semesterId: null });

  assert.deepEqual(namesIn(await roomGridForDay('monday', springId)), ['Spring Only Class'], 'the no-semester class no longer shows in Spring');
  assert.ok(namesIn(await roomGridForDay('monday', null)).includes('Unlabeled Class'), 'it shows under No Semester');

  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get(`/admin/schedule?tab=monday&semesterId=${springId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /<option value="[^"]*tab=monday&amp;semesterId=none"[^>]*>Unlabeled \(No Semester\) - Monday<\/option>/);
  assert.match(page.text, /Spring Pick - Monday/);

  const unlabeled = await request(app).get('/admin/schedule?tab=monday&semesterId=none').set('Cookie', cookie);
  assert.match(unlabeled.text, /Unlabeled Class/);
  assert.doesNotMatch(unlabeled.text, /Spring Only Class/);

  const manage = await request(app).get(`/admin/class-schedule/classes/${springClass}/manage`).set('Cookie', cookie);
  assert.match(manage.text, /Semester: Spring Pick/);
  const dialog = manage.text.slice(manage.text.indexOf('name="targetComboId"'));
  assert.match(dialog, /^name="targetComboId" required>\s*(<%#[\s\S]*?%>)?\s*<option value="" selected disabled>Choose a semester\/day\.\.\.<\/option>/);
  assert.match(dialog, /Unlabeled \(No Semester\) - Monday/);

  // Duplicating into Unlabeled makes a separate no-semester class.
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(manage.text)[1];
  const optionValue = /<option value="([^"]+)">Unlabeled \(No Semester\) - Monday<\/option>/.exec(dialog)[1];
  const dup = await request(app)
    .post(`/admin/class-schedule/classes/${springClass}/duplicate`)
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: csrf, targetComboId: optionValue });
  assert.equal(dup.status, 302);
  const copy = await db.prepare("SELECT id, semester_id FROM classes WHERE class_name = 'Spring Only Class (Copy)'").get();
  assert.ok(copy && copy.id !== springClass);
  assert.equal(copy.semester_id, null);
  assert.deepEqual(namesIn(await roomGridForDay('monday', springId)), ['Spring Only Class'], 'the copy is not in Spring');
});
