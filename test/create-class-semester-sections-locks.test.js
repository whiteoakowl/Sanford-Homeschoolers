// A real request: "When creating a class it should ask for sections. It
// should include semester and lock by age or grade selections."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `create-class-semester-sections-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `create-class-semester-sections-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Create Class asks for semester, sections and lock by grade/age, and saves them', async () => {
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2026 CC') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2027 CC') RETURNING id").get()).id;
  const teen = (await db.prepare("INSERT INTO sections (name) VALUES ('Teen CC') RETURNING id").get()).id;
  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];

  const page = await request(app).get(`/admin/schedule?tab=monday&semesterId=${fall}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  const dialog = /<dialog id="add-class-dialog-monday"[^]*?<\/dialog>/.exec(page.text)[0];
  assert.match(dialog, new RegExp(`<option value="${fall}" selected>Fall 2026 CC</option>`), 'semester picker starts on the open grid\'s semester');
  assert.match(dialog, new RegExp(`<option value="${spring}" >Spring 2027 CC</option>`));
  assert.match(dialog, /<select name="semesterId" required>/);
  assert.match(dialog, /name="lockByGrade" value="1" checked \/> Lock class by grade/);
  assert.match(dialog, /name="lockByAge" value="1" checked \/> Lock class by age/);
  assert.match(dialog, new RegExp(`name="sectionIds" value="${teen}"`));

  const csrf = csrfOf(page.text);
  const res = await request(app).post('/admin/class-schedule/classes/new').set('Cookie', cookie).type('form')
    .send(`_csrf=${encodeURIComponent(csrf)}&className=Teen+Robotics&day=monday&hourPosition=1&semesterId=${spring}&lockByGrade=0&lockByGrade=1&lockByAge=0&sectionIds=${teen}&gridSemesterId=${fall}`);
  assert.equal(res.status, 302);
  assert.match(res.headers.location, new RegExp(`semesterId=${spring}`), 'lands on the semester it was created in');
  const cls = await db.prepare("SELECT * FROM classes WHERE class_name = 'Teen Robotics'").get();
  assert.equal(cls.semester_id, spring);
  assert.equal(Number(cls.lock_by_grade), 1);
  assert.equal(Number(cls.lock_by_age), 0, 'unchecked age lock saved as off');
  assert.ok(await db.prepare('SELECT 1 FROM class_sections WHERE class_id = ? AND section_id = ?').get(cls.id, teen));
});
