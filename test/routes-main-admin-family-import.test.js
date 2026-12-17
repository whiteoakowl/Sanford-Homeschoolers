// Family-per-row import on Main Admin > Members (utils/familyImport.js).
// A real request: "Import members on main admin portal. Import columns:
// Mom last name, Mom first name, Dad last name, Dad first name, Address,
// City, State, Zip, Mom phone, Mom email, Dad email, Child 1 last name,
// Child 1 first name, Birthdate, Grade - continue through 6 kids. Make
// sure families will import correctly. Listing Mom as the primary parent.
// Remember only members who register for classes are added to the co-op
// admin member list." And: "members that are uploaded that are already in
// the system will kick out any new duplicates."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `main-admin-family-import-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `main-admin-family-import-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const XLSX = require('xlsx');
const { parseFamilyRow, normalizeGrade, isFamilySheet } = require('../utils/familyImport');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function login() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/members').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken };
}

const HEADERS = ['Mom Last Name', 'Mom First Name', 'Dad Last Name', 'Dad First Name', 'Address', 'City', 'State', 'Zip', 'Mom Phone', 'Mom Email', 'Dad Email'];
for (let n = 1; n <= 6; n++) HEADERS.push(`Child ${n} Last Name`, `Child ${n} First Name`, 'Birthdate', 'Grade');

function workbook(rows) {
  const ws = XLSX.utils.aoa_to_sheet([HEADERS, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Families');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function familyRow(f) {
  const row = [f.momLast, f.momFirst, f.dadLast || '', f.dadFirst || '', '12 Oak Ln', 'Sanford', 'NC', '27330', f.momPhone || '', f.momEmail || '', f.dadEmail || ''];
  for (let n = 0; n < 6; n++) {
    const c = (f.kids || [])[n];
    row.push(c ? c[0] : '', c ? c[1] : '', c ? c[2] : '', c ? c[3] : '');
  }
  return row;
}

async function upload(cookie, csrfToken, buffer) {
  return request(app).post('/main-admin/members/import?_csrf=' + encodeURIComponent(csrfToken)).set('Cookie', cookie).attach('file', buffer, 'families.xlsx');
}

test('parseFamilyRow assigns repeated Birthdate/Grade columns to the child just before them', () => {
  const row = { 'Mom Last Name': 'Lee', 'Mom First Name': 'Ann', 'Child 1 Last Name': '', 'Child 1 First Name': 'Max', Birthdate: '2016-01-02', Grade: '3', 'Child 2 Last Name': '', 'Child 2 First Name': 'Ivy', Birthdate_1: '2019-05-06', Grade_1: 'K' };
  const fam = parseFamilyRow(row);
  assert.equal(fam.momFirst, 'Ann');
  assert.deepEqual(fam.children, [
    { first: 'Max', birthday: '2016-01-02', grade: '3' },
    { first: 'Ivy', birthday: '2019-05-06', grade: 'K' },
  ]);
  assert.ok(isFamilySheet([row]));
  assert.ok(!isFamilySheet([{ 'First Name': 'A', 'Last Name': 'B' }]));
});

test('normalizeGrade maps common spellings to the site grade names', () => {
  assert.equal(normalizeGrade('5'), '5th Grade');
  assert.equal(normalizeGrade('1st'), '1st Grade');
  assert.equal(normalizeGrade('grade 3'), '3rd Grade');
  assert.equal(normalizeGrade('K'), 'Kindergarten');
  assert.equal(normalizeGrade('Pre K'), 'Pre-K');
  assert.equal(normalizeGrade(''), null);
});

test('a family row creates one family: Mom primary, Dad, six children with birthdates and grades, parent logins', async () => {
  const { cookie, csrfToken } = await login();
  const kids = [
    ['', 'Abel', '2012-01-10', '8th Grade'],
    ['', 'Bea', '2013-02-11', '7'],
    ['', 'Cal', '2014-03-12', '6th'],
    ['', 'Dot', '2016-04-13', '4'],
    ['', 'Eli', '2018-05-14', '2'],
    ['Walker-Jones', 'Fay', '2020-06-15', 'K'],
  ];
  const res = await upload(cookie, csrfToken, workbook([familyRow({ momLast: 'Walker', momFirst: 'Mia', dadLast: 'Walker', dadFirst: 'Sam', momEmail: 'mia.walker@example.com', dadEmail: 'sam.walker@example.com', momPhone: '919-555-0101', kids })]));
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /8 new member\(s\) created in 1 new family/);

  const mom = await db.prepare("SELECT * FROM members WHERE name = 'Mia Walker'").get();
  const dad = await db.prepare("SELECT * FROM members WHERE name = 'Sam Walker'").get();
  assert.equal(mom.member_type, 'parent');
  assert.equal(mom.is_primary_parent, 1);
  assert.equal(dad.is_primary_parent, 0);
  assert.equal(mom.family_id, dad.family_id);
  assert.equal(mom.phone, '919-555-0101');
  assert.equal(mom.city, 'Sanford');

  const children = await db.prepare("SELECT * FROM members WHERE family_id = ? AND member_type = 'student' ORDER BY birthday").all(mom.family_id);
  assert.deepEqual(children.map((c) => c.name), ['Abel Walker', 'Bea Walker', 'Cal Walker', 'Dot Walker', 'Eli Walker', 'Fay Walker-Jones']);
  assert.deepEqual(children.map((c) => c.grade_level), ['8th Grade', '7th Grade', '6th Grade', '4th Grade', '2nd Grade', 'Kindergarten']);
  assert.equal(children[0].birthday, '2012-01-10');

  const accounts = await db.prepare('SELECT email FROM member_accounts WHERE member_id IN (?, ?) ORDER BY email').all(mom.id, dad.id);
  assert.deepEqual(accounts.map((a) => a.email), ['mia.walker@example.com', 'sam.walker@example.com']);
});

test('re-uploading the same families adds no duplicates', async () => {
  const { cookie, csrfToken } = await login();
  const buffer = workbook([familyRow({ momLast: 'Reed', momFirst: 'Tara', dadLast: 'Reed', dadFirst: 'Paul', momEmail: 'tara.reed@example.com', kids: [['', 'Gus', '2015-07-07', '5'], ['', 'Hal', '2017-08-08', '3']] })]);
  await upload(cookie, csrfToken, buffer);
  const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM members WHERE name LIKE '% Reed'").get()).n;
  assert.equal(await count(), 4);
  const familiesBefore = (await db.prepare('SELECT COUNT(*) AS n FROM families').get()).n;

  const again = await upload(cookie, csrfToken, buffer);
  assert.equal(again.status, 302);
  assert.match(decodeURIComponent(again.headers.location), /0 new member\(s\).*4 already in the system/);
  assert.equal(await count(), 4);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM families').get()).n, familiesBefore);
});

test('a family already entered by hand is matched, and only the new child is added to it', async () => {
  const { cookie, csrfToken } = await login();
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Ortiz') RETURNING id").get()).id;
  const momId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, email) VALUES ('Rosa Ortiz', 'ortiz-mom', 'parent', ?, 1, 'rosa@example.com') RETURNING id").get(familyId)).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Leo Ortiz', 'ortiz-leo', 'student', ?)").run(familyId);

  const res = await upload(cookie, csrfToken, workbook([familyRow({ momLast: 'Ortiz', momFirst: 'Rosa', momEmail: 'ROSA@example.com', kids: [['', 'Leo', '2014-01-01', '6'], ['', 'Nina', '2019-02-02', '1']] })]));
  assert.equal(res.status, 200, 'blank fields on the existing members are offered on the merge confirm page');
  assert.match(res.text, /Confirm|Merge/i);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM members WHERE name = 'Rosa Ortiz'").get()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM members WHERE name = 'Leo Ortiz'").get()).n, 1);
  const nina = await db.prepare("SELECT * FROM members WHERE name = 'Nina Ortiz'").get();
  assert.equal(nina.family_id, familyId);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM families WHERE id = ?').get(familyId)).n, 1);
  assert.equal((await db.prepare('SELECT is_primary_parent FROM members WHERE id = ?').get(momId)).is_primary_parent, 1);
});

test('imported families show on Main Admin Members but not on the Co-op Admin list until a child enrolls in a class', async () => {
  const { cookie, csrfToken } = await login();
  await upload(cookie, csrfToken, workbook([familyRow({ momLast: 'Quill', momFirst: 'Opal', kids: [['', 'Pip', '2016-03-03', '4']] })]));

  const main = await request(app).get('/main-admin/members?q=Quill').set('Cookie', cookie);
  assert.match(main.text, /Opal Quill/);
  const coop = await request(app).get('/admin/members').set('Cookie', cookie);
  assert.doesNotMatch(coop.text, /Pip Quill/);

  const pip = await db.prepare("SELECT id FROM members WHERE name = 'Pip Quill'").get();
  const classId = (await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, 'Family Import Fixture') RETURNING id").get()).id;
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, pip.id);
  const coopAfter = await request(app).get('/admin/members').set('Cookie', cookie);
  assert.match(coopAfter.text, /Pip Quill/);
});

// A real request: "I changed a family a student member is under and when
// I click save member it says this member is already in the list. That
// is fine but I need to save the changes."
test('editing a member who shares a name with another member still saves; renaming onto a taken name is still blocked', async () => {
  const { cookie } = await login();
  const famA = (await db.prepare("INSERT INTO families (name) VALUES ('Twin Name A') RETURNING id").get()).id;
  const famB = (await db.prepare("INSERT INTO families (name) VALUES ('Twin Name B') RETURNING id").get()).id;
  const id = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Sam Same', 'same-1', 'student', ?) RETURNING id").get(famA)).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Sam Same', 'same-2', 'student')").run();
  await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Taken Name', 'taken-1', 'student')").run();

  const page = await request(app).get(`/main-admin/members/${id}/edit`).set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const save = await request(app).post(`/main-admin/members/${id}/edit`).set('Cookie', cookie).type('form').send({ name: 'Sam Same', memberType: 'student', familyId: String(famB), _csrf: csrf });
  assert.equal(save.status, 302);
  assert.doesNotMatch(save.headers.location, /error=/);
  assert.equal((await db.prepare('SELECT family_id FROM members WHERE id = ?').get(id)).family_id, famB);

  const rename = await request(app).post(`/main-admin/members/${id}/edit`).set('Cookie', cookie).type('form').send({ name: 'Taken Name', memberType: 'student', familyId: String(famB), _csrf: csrf });
  assert.match(decodeURIComponent(rename.headers.location), /already in the member list/);
  assert.equal((await db.prepare('SELECT name FROM members WHERE id = ?').get(id)).name, 'Sam Same');
});

// A real request: "Im trying to switch first parent name with 2nd parent
// name so the correct parent is the primary and it says this person is
// already in the member list... Allow me to switch names."
test('two parents in one family can trade names in one save', async () => {
  const { cookie } = await login();
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Swap Fam') RETURNING id").get()).id;
  const first = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent) VALUES ('Pat Swap', 'swap-1', 'parent', ?, 1) RETURNING id").get(fam)).id;
  const second = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Lee Swap', 'swap-2', 'parent', ?) RETURNING id").get(fam)).id;
  const page = await request(app).get(`/main-admin/members/${first}/edit`).set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const save = await request(app)
    .post(`/main-admin/members/${first}/edit`)
    .set('Cookie', cookie)
    .type('form')
    .send({ name: 'Lee Swap', memberType: 'parent', familyId: String(fam), 'additionalParents[0][id]': String(second), 'additionalParents[0][name]': 'Pat Swap', _csrf: csrf });
  assert.equal(save.status, 302);
  assert.doesNotMatch(decodeURIComponent(save.headers.location), /already in the member list/);
  assert.equal((await db.prepare('SELECT name FROM members WHERE id = ?').get(first)).name, 'Lee Swap');
  assert.equal((await db.prepare('SELECT name FROM members WHERE id = ?').get(second)).name, 'Pat Swap');
});

// Same request, found while reproducing it: the edit page still lists the
// OLD family's parent and siblings when a member is moved to another
// family, and saving used to re-create them as new copies in the new one.
test('moving a member to another family does not copy the old family into the new one', async () => {
  const { cookie } = await login();
  const oldFam = (await db.prepare("INSERT INTO families (name) VALUES ('Mover Old') RETURNING id").get()).id;
  const newFam = (await db.prepare("INSERT INTO families (name) VALUES ('Mover New') RETURNING id").get()).id;
  const momId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent) VALUES ('Mona Mover', 'mover-mom', 'parent', ?, 1) RETURNING id").get(oldFam)).id;
  const sibId = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, birthday) VALUES ('Sib Mover', 'mover-sib', 'student', ?, '2014-02-02') RETURNING id").get(oldFam)).id;
  const id = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, birthday) VALUES ('Kit Mover', 'mover-kit', 'student', ?, '2016-03-03') RETURNING id").get(oldFam)).id;

  const page = await request(app).get(`/main-admin/members/${id}/edit`).set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const res = await request(app)
    .post(`/main-admin/members/${id}/edit`)
    .set('Cookie', cookie)
    .type('form')
    .send({ name: 'Kit Mover', birthday: '2016-03-03', familyId: String(newFam), 'additionalParents[0][id]': String(momId), 'additionalParents[0][name]': 'Mona Mover', 'children[0][id]': String(sibId), 'children[0][name]': 'Sib Mover', 'children[0][birthdate]': '2014-02-02', _csrf: csrf });
  assert.equal(res.status, 302);
  assert.doesNotMatch(res.headers.location, /error=/);
  assert.equal((await db.prepare('SELECT family_id FROM members WHERE id = ?').get(id)).family_id, newFam);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM members WHERE name IN ('Mona Mover', 'Sib Mover')").get()).n, 2);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM members WHERE family_id = ?').get(newFam)).n, 1);
});
