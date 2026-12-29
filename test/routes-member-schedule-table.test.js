// Coverage for a real request: "Co-op admin portal, schedules, member
// schedules. Each member's schedule should look like this image. Also,
// member profile, schedules should also look like this. All member
// schedule pages, tabs etc. Should have export, pdf and print icons, in a
// row side by side." Every member schedule surface now renders the one
// shared views/partials/member-schedule-table.ejs (Class Details /
// Location/ Instructor, "Signed Up"/"Teaching"/... groups) with
// partials/member-schedule-actions.ejs's Export/PDF/Print row, backed by
// utils/schedule.js's memberScheduleTables and utils/memberScheduleOutput.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-schedule-table-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `member-schedule-table-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const { makeFloaterEligible } = require('./fixtures/floaterEligible');
const db = require('../db');
const { createClass, setEnrollment, addStaff, createSemester } = require('../utils/classSchedule');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginAsAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  return loginRes.headers['set-cookie'];
}

async function getBuffer(url, cookie) {
  return request(app)
    .get(url)
    .set('Cookie', cookie)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
}

function assertRealPdf(res) {
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.equal(res.body.subarray(0, 5).toString(), '%PDF-');
}

function assertPrintPreview(res) {
  assert.equal(res.status, 200);
  // print-auto.js convention: a preview page with its own Print button,
  // never an automatic window.print() on load.
  assert.match(res.text, /<button type="button" class="roster-action-btn print-action-btn" onclick="window.print\(\)">Print<\/button>/);
  assert.match(res.text, /<script src="\/js\/print-auto\.js(?:\?v=[0-9a-f]+)?"><\/script>/);
  assert.match(res.text, /class="member-schedule-table"/);
}

// The Export / PDF / Print trio, in one row, in that order.
function assertActionRow(html, base, query) {
  const q = query ? `\\?${query}` : '';
  const re = new RegExp(
    '<div class="member-schedule-actions no-print">\\s*' +
      `<a class="icon-btn" href="${base.csv}${q}" aria-label="Export CSV"[^>]*><svg class="icon"><use href="#icon-download"/></svg></a>\\s*` +
      `<a class="icon-btn" href="${base.pdf}${q}" aria-label="Download PDF"[^>]*><svg class="icon"><use href="#icon-pdf"/></svg></a>\\s*` +
      `<a class="icon-btn" href="${base.print}${q}" target="_blank" aria-label="Print"[^>]*><svg class="icon"><use href="#icon-printer"/></svg></a>`
  );
  assert.match(html, re);
}

const COOP = { csv: '/admin/schedule/export\\.csv', pdf: '/admin/schedule/download\\.pdf', print: '/admin/schedule/print' };
const MAIN = { csv: '/main-admin/members/schedule-export\\.csv', pdf: '/main-admin/members/schedule-download\\.pdf', print: '/main-admin/members/schedule-print' };
const OWN = { csv: '/portal/profile/schedules/export\\.csv', pdf: '/portal/profile/schedules/download\\.pdf', print: '/portal/profile/schedules/print' };

let counter = 0;
async function seedFamily() {
  counter += 1;
  const n = counter;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Vanderbilt ${n}`)).lastInsertRowid;
  const parentCode = await generateMemberCode();
  const parentId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, 'parent', ?, 1, 1)")
      .run(`Paula Vanderbilt ${n}`, parentCode, parentCode, familyId)
  ).lastInsertRowid;
  const studentCode = await generateMemberCode();
  const studentId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, active, birthday) VALUES (?, ?, ?, 'student', ?, 1, '2014-03-01')")
      .run(`Eden Vanderbilt ${n}`, studentCode, studentCode, familyId)
  ).lastInsertRowid;
  const teacherCode = await generateMemberCode();
  const teacherId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_code, member_type, active, email, phone) VALUES (?, ?, ?, 'parent', 1, ?, '919-555-0142')")
      .run(`Lara Snyder ${n}`, teacherCode, teacherCode, `lara${n}@example.com`)
  ).lastInsertRowid;

  // Dates from the class's semester+day Class Schedule Grid (class_schedules)
  // - the class itself has no Start/End Date of its own.
  const semester = await createSemester(`Fall 2026 #${n}`);
  await db
    .prepare("INSERT INTO class_schedules (title, day_of_week, semester_id, start_date, end_date) VALUES (?, 'monday', ?, '2026-08-24', '2026-11-16')")
    .run(`Fall Monday ${n}`, semester.id);
  // Its Wednesday grid too - a day panel only shows when the semester has
  // that day's grid.
  await db
    .prepare("INSERT INTO class_schedules (title, day_of_week, semester_id, start_date, end_date) VALUES (?, 'wednesday', ?, '2026-08-26', '2026-11-18')")
    .run(`Fall Wednesday ${n}`, semester.id);
  // Created Wednesday-first so the Monday-before-Wednesday order below is
  // the sort's doing, not insertion order.
  const wedClassId = await createClass({
    day: 'wednesday', hourPosition: 1, className: `Art Studio ${n}`, room: 'Room 7', startTime: '9:00 AM', endTime: '9:45 AM',
    startDate: '2026-08-26', endDate: '2026-11-18', semesterId: semester.id,
  });
  const peClassId = await createClass({
    day: 'monday', hourPosition: 2, className: `PE & Health ${n}`, room: 'Room 3', startTime: '10:00 AM', endTime: '10:45 AM',
    priceCents: 1500, semesterId: semester.id,
  });
  await addStaff(peClassId, teacherId, 'teacher');
  await addStaff(wedClassId, parentId, 'teacher');
  await setEnrollment(peClassId, [studentId]);
  await setEnrollment(wedClassId, [studentId]);
  return { n, familyId, parentId, studentId, teacherId, peClassId, wedClassId, semesterId: semester.id };
}

// A later real request: "Member schedules should look like the schedule
// card on the back of name tags. On parent portal, profile, schedule tab,
// co-op admin portal member schedules." The student's designed Schedule
// Card, Monday's panel before Wednesday's.
function assertStudentCard(html, f) {
  assert.match(html, /class="member-schedule-cards"/);
  const start = html.indexOf(`data-member-id="${f.studentId}"`);
  assert.ok(start > -1, "the student's own card");
  const card = html.slice(start, html.indexOf('class="msc-card"', start + 1) > -1 ? html.indexOf('class="msc-card"', start + 1) : undefined);
  assert.match(card, /class="badge-canvas"/);
  const pe = card.indexOf(`PE &amp; Health ${f.n}`);
  const art = card.indexOf(`Art Studio ${f.n}`);
  assert.ok(pe > -1 && art > -1 && pe < art, 'Monday class, then Wednesday class');
  assert.match(card, />10:00 AM</);
  assert.match(card, />Room 3</);
  assert.doesNotMatch(html, /class="member-schedule-table"/, 'the table is replaced by the card');
  // "On mobile, Monday and Wednesday should be on separate rows" - a
  // two-day card also carries its stacked phone version.
  assert.match(card, /class="msc-fit msc-stacked"/);
  // "Keep the teacher or assistant tags" - the parent's own card tags the
  // class they teach.
  const parentAt = html.indexOf(`data-member-id="${f.parentId}"`);
  assert.ok(parentAt > -1, "the parent's own card");
  assert.match(html.slice(parentAt), new RegExp(`Art Studio ${f.n}</span><span class="badge-role-tag"[^>]*>Teaching</span>`));
}

async function loginAsParent(parentId, n) {
  const email = `schedule-table-parent-${n}@example.com`;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(parentId, email, hashPassword('testpassword123'))
  ).id;
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, parentRole.id);
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/portal/profile' });
  return loginRes.headers['set-cookie'];
}

// The enrolled student's own table - every field the reference
// screenshot shows.
function assertStudentTable(html, f) {
  assert.match(html, new RegExp(`<h[12] class="member-schedule-name">(<a [^>]*>)?Eden Vanderbilt ${f.n}(</a>)?</h[12]>`));
  assert.match(html, /<h[23] class="member-schedule-subheading">Signed Up<\/h[23]>/);
  // A real request: Time first, then Class Details, with Location and
  // Teacher as their own separate columns.
  assert.match(html, /<th scope="col">Time<\/th>\s*<th scope="col">Class Details<\/th>\s*<th scope="col">Location<\/th>\s*<th scope="col">Teacher<\/th>/);
  assert.match(html, new RegExp(`class="member-schedule-class-title"[^>]*>PE &amp; Health ${f.n}<`));
  assert.match(html, /8-24-2026 – 11-16-2026/, 'date range from the class\'s semester+day grid');
  assert.match(html, /data-schedule-day="monday"[\s\S]*?member-schedule-daytime">10:00am – 10:45am</);
  // Room and teacher on their own lines (a real request: one single row
  // for each item, so a phone's narrow column doesn't cut them off).
  assert.match(html, /<span class="member-schedule-line member-schedule-room"[^>]*>Room 3<\/span>/);
  assert.match(html, new RegExp(`<span class="member-schedule-line member-schedule-teacher"[^>]*>Lara Snyder ${f.n}</span>`));
  assert.match(html, new RegExp(`<a class="member-schedule-line member-schedule-email" href="mailto:lara${f.n}@example.com"( title="[^"]*")?>lara${f.n}@example.com</a>`));
  assert.match(html, /<span class="member-schedule-line member-schedule-phone">919-555-0142<\/span>/);
  // A real request: "Take the price off the class schedules."
  assert.doesNotMatch(html, /member-schedule-price|>Price</);
  assert.doesNotMatch(html, /\$15\.00/);
  // The class's own Start/End Date wins over its grid's.
  assert.match(html, /8-26-2026 – 11-18-2026/);
  assert.match(html, /data-schedule-day="wednesday"[\s\S]*?member-schedule-daytime">9:00am – 9:45am</);
  const studentIdx = html.search(new RegExp(`class="member-schedule-name">(<a [^>]*>)?Eden Vanderbilt ${f.n}<`));
  const peIdx = html.indexOf(`PE &amp; Health ${f.n}`, studentIdx);
  const artIdx = html.indexOf(`Art Studio ${f.n}`, studentIdx);
  assert.ok(peIdx > -1 && artIdx > -1 && peIdx < artIdx, 'sorted by semester start date/day/time - the Monday class comes before the Wednesday one');
}

test('Co-op Admin member profile Class Schedule tab: shared table + Export/PDF/Print that all work', async () => {
  const cookie = await loginAsAdmin();
  const f = await seedFamily();

  const page = await request(app).get(`/admin/members/${f.studentId}?tab=schedule`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assertStudentTable(page.text, f);
  assert.match(page.text, new RegExp(`href="/admin/class-schedule/classes/${f.peClassId}/manage"`), 'class title is a link on the admin side');
  assertActionRow(page.text, COOP, `memberId=${f.studentId}`);

  const csv = await request(app).get(`/admin/schedule/export.csv?memberId=${f.studentId}`).set('Cookie', cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  const lines = csv.text.replace(/^\uFEFF/, '').split('\n');
  assert.equal(lines[0], '"Member Name","Role","Class","Semester","Start Date","End Date","Day","Time","Room","Instructor","Instructor Email","Instructor Phone"');
  assert.equal(lines.length, 3, 'one line per class');
  assert.equal(
    lines[1],
    `"Eden Vanderbilt ${f.n}","Signed Up","PE & Health ${f.n}","Fall 2026 #${f.n}","2026-08-24","2026-11-16","Mon","10:00am – 10:45am","Room 3","Lara Snyder ${f.n}","lara${f.n}@example.com","919-555-0142"`
  );

  assertRealPdf(await getBuffer(`/admin/schedule/download.pdf?memberId=${f.studentId}`, cookie));
  const print = await request(app).get(`/admin/schedule/print?memberId=${f.studentId}`).set('Cookie', cookie);
  assertPrintPreview(print);
  assertStudentTable(print.text, f);
});

test('Co-op Admin profile family "All" view: every member\'s table, parent\'s classes under Teaching, family-wide Export/PDF/Print', async () => {
  const cookie = await loginAsAdmin();
  const f = await seedFamily();

  const page = await request(app).get(`/admin/members/${f.parentId}?tab=schedule&family=all`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assertStudentTable(page.text, f);
  assertActionRow(page.text, COOP, `familyId=${f.familyId}`);
  const parentIdx = page.text.indexOf(`Paula Vanderbilt ${f.n}</`);
  const teachingIdx = page.text.indexOf('>Teaching<', parentIdx);
  assert.ok(parentIdx > -1 && teachingIdx > parentIdx, 'the parent\'s own class shows under a Teaching subheading');
  assert.ok(page.text.indexOf(`Paula Vanderbilt ${f.n}`) < page.text.indexOf(`Eden Vanderbilt ${f.n}`), 'parents first, then students');

  const csv = await request(app).get(`/admin/schedule/export.csv?familyId=${f.familyId}`).set('Cookie', cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.text, new RegExp(`"Paula Vanderbilt ${f.n}","Teaching","Art Studio ${f.n}"`));
  assert.match(csv.text, new RegExp(`"Eden Vanderbilt ${f.n}","Signed Up","PE & Health ${f.n}"`));
  assert.doesNotMatch(csv.text, new RegExp(`Lara Snyder ${f.n}","Teaching`), 'a member outside the family is not exported');

  assertRealPdf(await getBuffer(`/admin/schedule/download.pdf?familyId=${f.familyId}`, cookie));
  assertPrintPreview(await request(app).get(`/admin/schedule/print?familyId=${f.familyId}`).set('Cookie', cookie));
});

test('Co-op Admin > Schedules > Member Schedules: shared table per member, and Export/PDF/Print honor the filter', async () => {
  const cookie = await loginAsAdmin();
  const f = await seedFamily();

  const page = await request(app).get(`/admin/schedule?tab=members&familyId=${f.familyId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  // "Add filter by semester to the filter buttons."
  assert.match(page.text, /<select id="schedule-semester-filter-select" name="semesterId">/);
  const bySemester = await request(app).get(`/admin/schedule?tab=members&familyId=${f.familyId}&semesterId=${f.semesterId}`).set('Cookie', cookie);
  assert.equal(bySemester.status, 200);
  assertStudentCard(bySemester.text, f);
  assert.match(bySemester.text, new RegExp(`<option value="${f.semesterId}" selected>Fall 2026 #${f.n}</option>`));
  assert.match(bySemester.text, new RegExp(`Filter: [^<]*Fall 2026 #${f.n}`));
  assert.doesNotMatch(page.text, /schedule-card-grid/, 'the designed Schedule Card grid is replaced by the table');
  // Export / PDF / Print side by side (next to Import), same order. A
  // later request: the top PDF/Print print the name list; each family's
  // and member's own Print/PDF prints schedules.
  assert.match(
    page.text,
    new RegExp(
      `href="/admin/schedule/export\\.csv\\?tab=members&amp;familyId=${f.familyId}" aria-label="Export CSV"[^>]*>.*?</a>[\\s\\S]*?` +
        `<a class="icon-btn" href="/admin/schedule/names/download\\.pdf\\?tab=members&amp;familyId=${f.familyId}" aria-label="Download PDF of the name list"[^>]*>.*?</a>\\s*` +
        `<a class="icon-btn" href="/admin/schedule/names/print\\?tab=members&amp;familyId=${f.familyId}" target="_blank" aria-label="Print the name list"`
    )
  );

  const csv = await request(app).get(`/admin/schedule/export.csv?tab=members&type=student&familyId=${f.familyId}`).set('Cookie', cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.text, new RegExp(`"Eden Vanderbilt ${f.n}","Signed Up","PE & Health ${f.n}"`));
  assert.doesNotMatch(csv.text, new RegExp(`\\n"Paula Vanderbilt ${f.n}"`), 'type=student leaves parents out');

  assertRealPdf(await getBuffer(`/admin/schedule/download.pdf?tab=members&familyId=${f.familyId}`, cookie));
  assertPrintPreview(await request(app).get(`/admin/schedule/print?tab=members&familyId=${f.familyId}`).set('Cookie', cookie));

  // The per-member page and the Members page's Schedule dialog share it too.
  const manage = await request(app).get(`/admin/schedule/member/${f.studentId}/manage`).set('Cookie', cookie);
  assert.equal(manage.status, 200);
  assertStudentTable(manage.text, f);
  assertActionRow(manage.text, COOP, `memberId=${f.studentId}`);
  const fragment = await request(app).get(`/admin/members/${f.studentId}/schedule-fragment`).set('Cookie', cookie);
  assert.equal(fragment.status, 200);
  assertStudentTable(fragment.text, f);
  assertActionRow(fragment.text, COOP, `memberId=${f.studentId}`);
});

test('Main Admin member profile Class Schedule tab: shared table + its own Export/PDF/Print', async () => {
  const cookie = await loginAsAdmin();
  const f = await seedFamily();

  const page = await request(app).get(`/main-admin/members/${f.studentId}?tab=schedule`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assertStudentTable(page.text, f);
  assertActionRow(page.text, MAIN, `memberId=${f.studentId}`);

  const all = await request(app).get(`/main-admin/members/${f.parentId}?tab=schedule&family=all`).set('Cookie', cookie);
  assert.equal(all.status, 200);
  assertActionRow(all.text, MAIN, `familyId=${f.familyId}`);

  const csv = await request(app).get(`/main-admin/members/schedule-export.csv?memberId=${f.studentId}`).set('Cookie', cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.text, new RegExp(`"Eden Vanderbilt ${f.n}","Signed Up","PE & Health ${f.n}"`));

  assertRealPdf(await getBuffer(`/main-admin/members/schedule-download.pdf?familyId=${f.familyId}`, cookie));
  const print = await request(app).get(`/main-admin/members/schedule-print?memberId=${f.studentId}`).set('Cookie', cookie);
  assertPrintPreview(print);
  assertStudentTable(print.text, f);
});

test('My Profile > Schedules: shared table + Export/PDF/Print scoped to the member\'s own family', async () => {
  const f = await seedFamily();
  const other = await seedFamily();
  const cookie = await loginAsParent(f.parentId, f.n);

  const page = await request(app).get(`/portal/profile?tab=schedules&semesterId=${f.semesterId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assertStudentCard(page.text, f);
  assert.match(page.text, /<select id="profile-schedule-semester-select" name="semesterId">/);
  assert.match(page.text, new RegExp(`<option value="${f.semesterId}" selected>Fall 2026 #${f.n}</option>`));
  assert.doesNotMatch(page.text, new RegExp(`data-member-id="${other.studentId}"`), "another family's card never shows");
  assertActionRow(page.text, OWN, '');
  assert.doesNotMatch(page.text, /href="\/admin\/class-schedule/, 'no admin-only class links on a member\'s own profile');

  const csv = await request(app).get('/portal/profile/schedules/export.csv').set('Cookie', cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.text, new RegExp(`"Eden Vanderbilt ${f.n}","Signed Up","PE & Health ${f.n}"`));
  assert.match(csv.text, new RegExp(`"Paula Vanderbilt ${f.n}","Teaching","Art Studio ${f.n}"`));
  assert.doesNotMatch(csv.text, new RegExp(`Vanderbilt ${other.n}`), 'another family never shows up in this family\'s export');

  const kidOnly = await request(app).get(`/portal/profile/schedules/export.csv?memberId=${f.studentId}`).set('Cookie', cookie);
  assert.equal(kidOnly.status, 200);
  assert.doesNotMatch(kidOnly.text, new RegExp(`\\n"Paula Vanderbilt ${f.n}"`), 'only the requested family member\'s own rows');

  assertRealPdf(await getBuffer('/portal/profile/schedules/download.pdf', cookie));
  const print = await request(app).get('/portal/profile/schedules/print').set('Cookie', cookie);
  assertPrintPreview(print);
  assertStudentTable(print.text, f);
  assert.doesNotMatch(print.text, /href="\/admin\/search/, 'a member\'s own print page uses the portal nav, not Co-op Admin\'s');

  // Authorization: another family's member is a 404 in every format.
  for (const output of ['export.csv', 'download.pdf', 'print']) {
    const res = await request(app).get(`/portal/profile/schedules/${output}?memberId=${other.studentId}`).set('Cookie', cookie);
    assert.equal(res.status, 404, `${output} must not expose another family's schedule`);
  }
  // ...and a member can't use the admin export routes either.
  const adminCsv = await request(app).get(`/admin/schedule/export.csv?memberId=${other.studentId}`).set('Cookie', cookie);
  assert.notEqual(adminCsv.status, 200);
  const mainAdminCsv = await request(app).get(`/main-admin/members/schedule-export.csv?memberId=${other.studentId}`).set('Cookie', cookie);
  assert.notEqual(mainAdminCsv.status, 200);

  // Signed out: sent to log in.
  const anon = await request(app).get('/portal/profile/schedules/export.csv');
  assert.equal(anon.status, 302);
  assert.match(anon.headers.location, /^\/login/);
});

// Later: "Member schedules, should be one fluid schedule in order
// according to time. Teaching assistant and floater positions should all
// be on one card" - the floater hour is a row in the one schedule, tagged.
test('a parent\'s Floater Assignments hour is a Floater row in their one schedule', async () => {
  const { getListByDay, sectionsForList, addMemberToSection } = require('../utils/volunteers');
  const { memberScheduleTables } = require('../utils/schedule');
  const floaterId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Floater Fiona', 'floater-fiona', 'parent', 1)").run()).lastInsertRowid;
  const list = await getListByDay('monday');
  const sections = await sectionsForList(list.id);
  await makeFloaterEligible(db, { parentId: floaterId, day: 'monday', positions: [3] });
  await addMemberToSection(list.id, floaterId, sections.find((s) => s.position === 3).id);

  const [table] = await memberScheduleTables([{ id: floaterId, name: 'Floater Fiona' }]);
  assert.equal(table.groups.length, 1);
  const floater = table.groups[0].entries.filter((e) => e.kind === 'floater');
  assert.equal(floater.length, 1);
  assert.equal(floater[0].title, 'Floater');
  assert.equal(floater[0].roleLabel, 'Floater');
  assert.equal(floater[0].dayShort, 'Mon');
});

// A real request: "Class information should be next to class title and
// time, especially on mobile. Outside of the class cards their should be
// distinct day titles seperating the schedules by day."
test('Member Schedules: each member\'s Schedule Card shows Monday\'s panel before Wednesday\'s', async () => {
  const cookie = await loginAsAdmin();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Day Title Kid', 'DTK-1', 'student', 1) RETURNING id").get()).id;
  const sem = await createSemester('Day Title Semester');
  for (const day of ['wednesday', 'monday']) {
    await db.prepare('INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES (?, ?, ?)').run(`Day Title ${day}`, day, sem.id);
  }
  const wed = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Day Title Wed Class', room: 'Room 9', semesterId: sem.id });
  const mon = await createClass({ day: 'monday', hourPosition: 1, className: 'Day Title Mon Class', room: 'Room 8', semesterId: sem.id });
  await setEnrollment(wed, [kid]);
  await setEnrollment(mon, [kid]);
  const res = await request(app).get(`/admin/schedule?tab=members&memberId=${kid}&semesterId=${sem.id}`).set('Cookie', cookie);
  assert.equal(res.status, 200);
  const card = res.text.slice(res.text.indexOf(`data-member-id="${kid}"`));
  const monTitle = card.search(/>Monday<\/span>/);
  const wedTitle = card.search(/>Wednesday<\/span>/);
  assert.ok(monTitle > 0 && wedTitle > monTitle, 'Monday panel, then Wednesday panel');
  assert.ok(card.indexOf('Day Title Mon Class') > monTitle && card.indexOf('Day Title Mon Class') < wedTitle, "Monday's class sits under Monday");
  assert.ok(card.indexOf('Day Title Wed Class') > wedTitle, "Wednesday's class sits under Wednesday");
  assert.match(res.text, /<script src="\/js\/schedule-card-fit\.js(?:\?v=[0-9a-f]+)?"><\/script>/, 'cards shrink to fit a phone');
});

test('teaching, assisting and floater rows share one schedule table in time order', async () => {
  const { memberScheduleTables } = require('../utils/schedule');
  const tables = memberScheduleTables;
  const adult = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Mixed Martha', 'mixed-martha', 'parent', 1) RETURNING id").get()).id;
  const late = await createClass({ day: 'monday', hourPosition: 2, className: 'Mixed Late Class', room: 'Room 2' });
  const early = await createClass({ day: 'monday', hourPosition: 1, className: 'Mixed Early Class', room: 'Room 1' });
  await db.prepare("UPDATE classes SET start_time = '13:00', end_time = '14:00' WHERE id = ?").run(late);
  await db.prepare("UPDATE classes SET start_time = '09:00', end_time = '10:00' WHERE id = ?").run(early);
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher'), (?, ?, 'assistant')").run(late, adult, early, adult);
  const [table] = await tables([{ id: adult, name: 'Mixed Martha' }]);
  assert.equal(table.groups.length, 1);
  assert.equal(table.groups[0].label, 'Schedule');
  assert.deepEqual(table.groups[0].entries.map((e) => [e.title, e.roleLabel]), [['Mixed Early Class', 'Assisting'], ['Mixed Late Class', 'Teaching']]);
});

test('the stacked phone card puts each day panel full width, one above the other; printed name tag backs get no role tags', async () => {
  const { stackedLayout } = require('../utils/memberScheduleCards');
  const { DEFAULT_LAYOUT } = require('../utils/scheduleCardBadge');
  const stacked = stackedLayout(DEFAULT_LAYOUT);
  const [mon, wed] = ['mon-table', 'wed-table'].map((id) => stacked.layout.elements.find((el) => el.id === id));
  assert.equal(mon.x, wed.x);
  assert.equal(mon.width, wed.width);
  assert.ok(mon.width > 300, 'each panel spans the card');
  assert.ok(wed.y >= mon.y + mon.height, 'Wednesday sits below Monday');
  const phone = stacked.layout.elements.find((el) => el.id === 'parent-phone');
  assert.ok(phone.y >= wed.y + wed.height, 'the parent phone line moves below both panels');
  assert.ok(stacked.height > 216);

  const f = await seedFamily();
  const { buildCardPairs } = require('../utils/cardPairs');
  const parent = await db.prepare('SELECT * FROM members WHERE id = ?').get(f.parentId);
  const [pair] = await buildCardPairs([parent]);
  assert.doesNotMatch(pair.scheduleCard.html, /badge-role-tag/);
});

// A real request: "Day schedule grids will only show up on member schedule
// pages if it exists in the semester settings. So if there isn't a Monday
// schedule, that grid won't show."
test('a day panel only shows when the semester has that day\'s schedule grid', async () => {
  const cookie = await loginAsAdmin();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Grid Rule Kid', 'GRK-1', 'student', 1) RETURNING id").get()).id;
  const sem = await createSemester('Wednesday Only Semester');
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Wed Only', 'wednesday', ?)").run(sem.id);
  const mon = await createClass({ day: 'monday', hourPosition: 1, className: 'Grid Rule Mon Class', semesterId: sem.id });
  const wed = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Grid Rule Wed Class', semesterId: sem.id });
  await setEnrollment(mon, [kid]);
  await setEnrollment(wed, [kid]);
  const res = await request(app).get(`/admin/schedule?tab=members&memberId=${kid}&semesterId=${sem.id}`).set('Cookie', cookie);
  const card = res.text.slice(res.text.indexOf(`data-member-id="${kid}"`));
  assert.match(card, />Wednesday<\/span>/);
  assert.match(card, /Grid Rule Wed Class/);
  assert.doesNotMatch(card, />Monday<\/span>/, 'no Monday grid in this semester, so no Monday panel');
  assert.doesNotMatch(card, /msc-stacked/, 'one day - nothing to stack');

  // A semester with no day grids at all has no cards.
  const empty = await createSemester('No Grids Semester');
  const none = await request(app).get(`/admin/schedule?tab=members&memberId=${kid}&semesterId=${empty.id}`).set('Cookie', cookie);
  assert.equal(none.status, 200);
  assert.doesNotMatch(none.text, new RegExp(`data-member-id="${kid}"`));
  assert.match(none.text, /No schedules found/);
});
