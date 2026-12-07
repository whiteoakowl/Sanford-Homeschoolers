// A real request: "Co-op admin portal. Add archived classes button on the
// class schedules page. When you click it you can see a list of all
// archived classes and filter to filter by semester/day/year and an
// unarchive button next to each class. Each individual class should have
// an archive button. This should also be available in bulk edit... When a
// class is archived it no longer appears in searches, on classroom
// dashboard, class chats are archived, rosters, attendance everything.
// Make sure there is an archive storage for each section."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `class-archive-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `class-archive-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
const { createClass, setEnrollment, allClassesList, gridForDay } = require('../utils/classSchedule');
const { registerForClass, classRegistrationLogRows } = require('../utils/classRegistration');
const { schedulesForMembers } = require('../utils/schedule');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('archive a class: hidden everywhere, kept view-only, listed with filters, unarchive and bulk archive', async () => {
  const admin = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2026 Class Archive') RETURNING id").get()).id;
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id, visible_to_members) VALUES ('Fall 2026 - Monday', 'monday', ?, 1)").run(fall);
  const gone = await createClass({ day: 'monday', hourPosition: 1, className: 'Archived Pottery', room: 'Room 1', semesterId: fall });
  const kept = await createClass({ day: 'monday', hourPosition: 2, className: 'Still Robotics', room: 'Room 2', semesterId: fall });
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Arc') RETURNING id").get()).id;
  const code = await generateMemberCode();
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES ('Ari Arc', ?, ?, 'parent', ?, 1, 1) RETURNING id").get(code, code, fam)).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Kit Arc', 'KA-1', 'student', ?, 1) RETURNING id").get(fam)).id;
  await setEnrollment(gone, [kid]);
  await setEnrollment(kept, [kid]);
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(gone, parent);
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'arc@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  for (const role of ['parent', 'teacher']) await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = ?))').run(acct, role);
  await db.prepare("INSERT INTO class_registrations (class_id, student_id, registered_by_account_id, status) VALUES (?, ?, ?, 'confirmed')").run(gone, kid, acct);
  await db.prepare('INSERT INTO class_chat_messages (class_id, author_name, body) VALUES (?, ?, ?)').run(gone, 'mainadmin', 'Kiln day!');
  const parentCookie = (await request(app).post('/login').type('form').send({ email: 'arc@example.com', password: 'testpassword123' })).headers['set-cookie'];

  // The class page and its popup each have an Archive button; the grid has Archived Classes.
  const manage = await request(app).get(`/admin/class-schedule/classes/${gone}/manage`).set('Cookie', admin);
  assert.match(manage.text, new RegExp(`action="/admin/class-schedule/classes/${gone}/archive"`));
  const frag = await request(app).get(`/admin/class-schedule/classes/${gone}/view-fragment`).set('Cookie', admin);
  assert.match(frag.text, new RegExp(`action="/admin/class-schedule/classes/${gone}/archive"`));
  const grid = await request(app).get(`/admin/schedule?tab=monday&semesterId=${fall}`).set('Cookie', admin);
  // An icon next to Print and PDF (a later request).
  assert.match(grid.text, /href="\/admin\/class-schedule\/[a-z]+\/print[^"]*" target="_blank" aria-label="Print" title="Print"><svg class="icon"><use href="#icon-printer"\/><\/svg><\/a>\s*<a class="icon-btn" href="\/admin\/class-schedule\/archived" aria-label="Archived Classes" title="Archived Classes"><svg class="icon"><use href="#icon-archive"\/>/);
  assert.match(grid.text, /action="\/admin\/class-schedule\/classes\/bulk-archive"/);
  const csrf = csrfOf(manage.text);

  const arch = await request(app).post(`/admin/class-schedule/classes/${gone}/archive`).set('Cookie', admin).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(arch.headers.location), /Archived "Archived Pottery"/);

  // Hidden everywhere.
  assert.ok(!(await allClassesList(null)).some((c) => c.id === gone), 'class lists, every portal');
  assert.ok((await allClassesList(null)).some((c) => c.id === kept));
  assert.ok(!JSON.stringify(await gridForDay('monday', fall)).includes('Archived Pottery'), 'schedule grid');
  assert.ok(!(await classRegistrationLogRows()).some((r) => r.className === 'Archived Pottery'), 'registration log');
  assert.ok(!JSON.stringify(await schedulesForMembers([kid])).includes('Archived Pottery'), 'member schedules');
  const dash = await request(app).get(`/parent/classes/dashboard?viewer=student-${kid}`).set('Cookie', parentCookie);
  assert.doesNotMatch(dash.text, /Archived Pottery/, 'classroom dashboard');
  assert.match(dash.text, /Still Robotics/);
  assert.equal((await request(app).get(`/parent/classes/${gone}/fragment`).set('Cookie', parentCookie)).status, 404);
  const teach = await request(app).get('/teacher/classes').set('Cookie', parentCookie);
  assert.doesNotMatch(teach.text, /Archived Pottery/, "teacher's classes");
  const rosters = await request(app).get('/admin/rosters?tab=classes').set('Cookie', admin);
  assert.doesNotMatch(rosters.text, /Archived Pottery/, 'class rosters / attendance');
  const chats = await request(app).get('/admin/forums').set('Cookie', admin);
  assert.doesNotMatch(chats.text, /Archived Pottery/, 'class chats');
  const reg = await registerForClass({ classId: gone, studentId: kid, accountId: acct, portalRoles: ['parent'], registrantType: 'parent' });
  assert.equal(reg.ok, false, 'no new registrations');

  // Its own page keeps every section, view-only.
  const view = await request(app).get(`/admin/class-schedule/classes/${gone}/manage?tab=chat`).set('Cookie', admin);
  assert.match(view.text, /Archived class - view only/);
  assert.match(view.text, /Kiln day!/);
  assert.doesNotMatch(view.text, />Delete Class</);
  const edit = await request(app).post(`/admin/class-schedule/classes/${gone}/staff/add`).set('Cookie', admin).type('form').send({ _csrf: csrf, memberId: kid, role: 'assistant' });
  assert.match(decodeURIComponent(edit.headers.location), /This class is archived, so it is view-only/);
  const rosterView = await request(app).get(`/admin/rosters?tab=class-${gone}`).set('Cookie', admin);
  assert.match(rosterView.text, /This class is archived, so its roster and attendance/);
  const att = await request(app).post(`/admin/rosters/class-${gone}/attendance`).set('Cookie', admin).set('X-Requested-With', 'fetch').set('X-CSRF-Token', csrf).type('form').send({ [`status:${kid}:2026-09-07`]: 'present' });
  assert.equal(att.status, 409);

  // Archived Classes list with filters and Unarchive.
  const list = await request(app).get('/admin/class-schedule/archived').set('Cookie', admin);
  assert.equal(list.status, 200);
  assert.match(list.text, /Archived Pottery/);
  assert.doesNotMatch(list.text, /Still Robotics/);
  assert.match(list.text, /<option value="\d+" >Fall 2026 Class Archive<\/option>/);
  assert.match(list.text, /<option value="monday" >Monday<\/option>/);
  assert.match(list.text, /<option value="2026" >2026<\/option>/);
  assert.match(list.text, new RegExp(`action="/admin/class-schedule/classes/${gone}/unarchive"`));
  assert.match(list.text, new RegExp(`classes/${gone}/manage\\?tab=attendance`));
  assert.doesNotMatch((await request(app).get('/admin/class-schedule/archived?day=wednesday').set('Cookie', admin)).text, /Archived Pottery/);
  assert.doesNotMatch((await request(app).get('/admin/class-schedule/archived?year=2019').set('Cookie', admin)).text, /Archived Pottery/);
  assert.match((await request(app).get(`/admin/class-schedule/archived?semesterId=${fall}&day=monday&year=2026`).set('Cookie', admin)).text, /Archived Pottery/);

  const un = await request(app).post(`/admin/class-schedule/classes/${gone}/unarchive`).set('Cookie', admin).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(un.headers.location), /Unarchived "Archived Pottery"/);
  assert.ok((await allClassesList(null)).some((c) => c.id === gone));
  assert.ok((await classRegistrationLogRows()).some((r) => r.className === 'Archived Pottery'));

  // Bulk Edit: archive several at once.
  const bulk = await request(app).post('/admin/class-schedule/classes/bulk-archive').set('Cookie', admin).type('form').send({ _csrf: csrf, classIds: `${gone},${kept}`, day: 'monday', gridSemesterId: String(fall) });
  assert.match(decodeURIComponent(bulk.headers.location), /Archived 2 classes/);
  assert.match(bulk.headers.location, new RegExp(`tab=monday&semesterId=${fall}`));
  const ids = (await allClassesList(null)).map((c) => c.id);
  assert.ok(!ids.includes(gone) && !ids.includes(kept));
});
