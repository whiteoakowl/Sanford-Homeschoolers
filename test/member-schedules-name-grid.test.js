// A real request: "Member schedules on co-op admin portal ... the first
// page should be this. Three columns of names side by side. ABC order by
// last name ... Each column should only have about 30 names ... When you
// click on the name (which should be primary parent) it will expand and
// show the schedules for everyone in that family."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-schedules-grid-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `member-schedules-grid-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('Member Schedules opens on a 3-column name grid of up to 90 primary parents; a name opens that family', async () => {
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const classId = (await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, 'Grid Art')").run()).lastInsertRowid;
  const famIds = [];
  // 95 families, so a second page exists. Last names sort Grid000..Grid094.
  for (let i = 0; i < 95; i++) {
    const n = String(i).padStart(3, '0');
    const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Grid${n}`)).id;
    famIds.push(fam);
    await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES (?, ?, 'parent', 1, ?, 1)").run(`Pat Grid${n}`, `gp${n}`, fam);
    const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id) VALUES (?, ?, 'student', 1, ?)").run(`Kid Grid${n}`, `gk${n}`, fam)).lastInsertRowid;
    await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, kid);
  }

  const res = await request(app).get('/admin/schedule?tab=members').set('Cookie', cookie);
  assert.equal(res.status, 200);
  assert.match(res.text, /class="ms-name-grid"[^>]*--ms-rows: 30/);
  const names = [...res.text.matchAll(/class="ms-name-link[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.equal(names.length, 90);
  // Column order: alphabetical down the page (column 1 first).
  assert.deepEqual(names.slice(0, 3), ['Pat Grid000', 'Pat Grid001', 'Pat Grid002']);
  assert.equal(names[30], 'Pat Grid030');
  // Nothing is expanded until a name is clicked - no schedule cards yet.
  assert.doesNotMatch(res.text, /<details class="ms-family"/);

  const page2 = await request(app).get('/admin/schedule?tab=members&page=2').set('Cookie', cookie);
  const names2 = [...page2.text.matchAll(/class="ms-name-link[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(names2, ['Pat Grid090', 'Pat Grid091', 'Pat Grid092', 'Pat Grid093', 'Pat Grid094']);

  const open = await request(app).get(`/admin/schedule?tab=members&open=f${famIds[4]}`).set('Cookie', cookie);
  assert.match(open.text, /class="ms-name-link is-open"[^>]*>Pat Grid004</);
  assert.equal([...open.text.matchAll(/<details class="ms-family"/g)].length, 1);
  const openSection = open.text.slice(open.text.indexOf('id="ms-open"'));
  assert.match(openSection, /Kid Grid004/);
  assert.doesNotMatch(openSection, /Kid Grid005/);

  // A later request: clicking a name swaps the family in without a page
  // reload - the page asks for just that family (?fragment=1).
  const frag = await request(app).get(`/admin/schedule?tab=members&open=f${famIds[4]}&fragment=1`).set('Cookie', cookie);
  assert.equal(frag.status, 200);
  assert.doesNotMatch(frag.text, /<html|ms-name-grid/, 'only the family, not the whole page');
  assert.match(frag.text, /Kid Grid004/);
  // Print/PDF in the family's blue bar (both members) and beside each name (one member).
  const forms = [...frag.text.matchAll(/<form method="POST" action="\/admin\/schedule\/print-cards"[\s\S]*?<\/form>/g)].map((m) => m[0]);
  assert.equal(forms.length, 3, 'one for the family, one per member');
  assert.equal([...forms[0].matchAll(/name="memberIds"/g)].length, 2);
  assert.match(forms[0], /download\.pdf/);
  assert.equal([...forms[1].matchAll(/name="memberIds"/g)].length, 1);

  // The top Print/PDF print the name list, not schedules.
  assert.match(res.text, /href="\/admin\/schedule\/names\/print\?/);
  assert.match(res.text, /href="\/admin\/schedule\/names\/download\.pdf\?/);
  const nameList = await request(app).get('/admin/schedule/names/print?tab=members').set('Cookie', cookie);
  assert.equal(nameList.status, 200);
  const printed = [...nameList.text.matchAll(/<li>([^<]+)<\/li>/g)].map((m) => m[1]);
  assert.equal(printed.length, 95, 'every family, not just the page on screen');
  assert.equal(printed[0], 'Pat Grid000');
  assert.doesNotMatch(nameList.text, /Kid Grid000/);
});
