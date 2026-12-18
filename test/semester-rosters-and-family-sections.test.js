// Real requests:
// - "Make sure for co-op attendance sheets the names are only added to the
//   correct semester/day. If they are teaching a Wednesday class in spring
//   they [shouldn't] be showing up on the fall Wednesday attendance roster."
// - "Co-op member list. Each member row currently shows what roster the
//   family is on. It should just show what sections that family is
//   assigned to."
// - "On member profiles for add members to sections. The sections should
//   be per family not per member."
// - "Settings for member sections. Be able to have members automatically
//   added to a section if they register for a class that semester, should
//   be drop down to choose which semester its pulling from."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `semester-rosters-family-sections-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `semester-rosters-family-sections-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, setEnrollment, addStaff, ensureDayRoster, syncDayMemberRosters } = require('../utils/classSchedule');
const { setActiveKioskSemesterId } = require('../utils/kioskSettings');
const { setFamilySections, addFamilySections, removeFamilySection } = require('../utils/sections');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];
const rosterIds = async (rosterId) => (await db.prepare('SELECT member_id FROM roster_members WHERE roster_id = ?').all(rosterId)).map((r) => r.member_id);

async function family(name) {
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(name)).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES (?, ?, 'parent', ?, 1, 1) RETURNING id").get(`${name} Parent`, `${name}-p`, fam)).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, 'student', ?, 1) RETURNING id").get(`${name} Kid`, `${name}-k`, fam)).id;
  return { fam, parent, kid };
}

test('each semester\'s Wednesday rosters only hold that semester\'s teachers and students', async () => {
  const fall = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2026 R') RETURNING id").get()).id;
  const spring = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2027 R') RETURNING id").get()).id;
  await setActiveKioskSemesterId(fall);
  const fallFam = await family('Fallon');
  const springFam = await family('Springer');
  const fallClass = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Fall Art', semesterId: fall });
  const springClass = await createClass({ day: 'wednesday', hourPosition: 1, className: 'Spring Art', semesterId: spring });
  await setEnrollment(fallClass, [fallFam.kid]);
  await addStaff(fallClass, fallFam.parent, 'teacher');
  await setEnrollment(springClass, [springFam.kid]);
  await addStaff(springClass, springFam.parent, 'teacher');
  await syncDayMemberRosters('wednesday');

  const fallParents = await rosterIds(await ensureDayRoster('wednesday', 'parent', fall));
  const springParents = await rosterIds(await ensureDayRoster('wednesday', 'parent', spring));
  const fallStudents = await rosterIds(await ensureDayRoster('wednesday', 'student', fall));
  const springStudents = await rosterIds(await ensureDayRoster('wednesday', 'student', spring));
  assert.ok(fallParents.includes(fallFam.parent));
  assert.ok(!fallParents.includes(springFam.parent), 'a Spring teacher is not on the Fall Wednesday roster');
  assert.ok(springParents.includes(springFam.parent), 'they are on Spring\'s');
  assert.ok(!springParents.includes(fallFam.parent));
  assert.ok(fallStudents.includes(fallFam.kid) && !fallStudents.includes(springFam.kid));
  assert.ok(springStudents.includes(springFam.kid) && !springStudents.includes(fallFam.kid));
});

test('sections are per family: set, add and remove reach the whole family, and the member list shows them', async () => {
  const fam = await family('Sectioner');
  const a = (await db.prepare("INSERT INTO sections (name) VALUES ('Teen Co-op') RETURNING id").get()).id;
  const b = (await db.prepare("INSERT INTO sections (name) VALUES ('Choir') RETURNING id").get()).id;
  await setFamilySections(fam.parent, [a]);
  const of = async (id) => (await db.prepare('SELECT section_id FROM member_sections WHERE member_id = ? ORDER BY section_id').all(id)).map((r) => r.section_id);
  assert.deepEqual(await of(fam.kid), [a], 'the kid got it too');
  await addFamilySections(fam.kid, [b]);
  assert.deepEqual(await of(fam.parent), [a, b]);
  await removeFamilySection(fam.parent, a);
  assert.deepEqual(await of(fam.kid), [b]);

  // Co-op member list (only families with an enrolled student show there).
  const cls = await createClass({ day: 'monday', hourPosition: 1, className: 'Section Class' });
  await setEnrollment(cls, [fam.kid]);
  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const list = await request(app).get('/admin/members?pageSize=all').set('Cookie', cookie);
  // Past the semester quick view (names only) - the member rows below it.
  // (and past the Filter dialog's Member dropdown, which lists every name).
  const rows = list.text.slice(list.text.indexOf('members-search-filter-row')).replace(/<select id="member-filter-member"[^]*?<\/select>/, '');
  const row = /Sectioner Parent[^]*?member-row-actions/.exec(rows)[0];
  assert.match(row, /title="Family sections">\s*<svg class="icon"><use href="#icon-tag"\/><\/svg>\s*Choir/);
  assert.doesNotMatch(row, /Monday Parents|Monday Students/, 'no roster names on the row');

  // The profile has one Family Sections control.
  const edit = await request(app).get(`/admin/members/${fam.kid}/edit`).set('Cookie', cookie);
  assert.match(edit.text, /Family Sections/);
  assert.match(edit.text, /name="familySectionIds"/);
  assert.doesNotMatch(edit.text, new RegExp(`name="sectionIds_${fam.parent}"`));
});

test('a section can auto-add every family registered for classes on chosen schedule grids (a semester\'s days)', async () => {
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2028 Auto') RETURNING id").get()).id;
  const other = (await db.prepare("INSERT INTO semesters (title) VALUES ('Other Auto') RETURNING id").get()).id;
  const grid = (await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Spring 2028 Auto - Monday', 'monday', ?) RETURNING id").get(sem)).id;
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Other Auto - Monday', 'monday', ?)").run(other);
  const reg = await family('Autoreg');
  const teach = await family('Autoteach');
  const elsewhere = await family('Elsewhere');
  const late = await family('Latecomer');
  const c1 = await createClass({ day: 'monday', hourPosition: 2, className: 'Auto Class', semesterId: sem });
  const c2 = await createClass({ day: 'monday', hourPosition: 3, className: 'Other Class', semesterId: other });
  await setEnrollment(c1, [reg.kid]);
  await addStaff(c1, teach.parent, 'assistant');
  await setEnrollment(c2, [elsewhere.kid]);

  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const page = await request(app).get('/main-admin/sections').set('Cookie', cookie);
  assert.match(page.text, new RegExp(`name="autoClassScheduleIds" value="${grid}"`));
  assert.match(page.text, /Monday \(Spring 2028 Auto\)/);
  await request(app).post('/main-admin/sections/new').set('Cookie', cookie).type('form').send({ _csrf: csrfOf(page.text), name: 'Spring 28 Families', autoClassScheduleIds: String(grid) });
  const sectionId = (await db.prepare("SELECT id FROM sections WHERE name = 'Spring 28 Families'").get()).id;
  const inSection = async () => new Set((await db.prepare('SELECT member_id FROM member_sections WHERE section_id = ?').all(sectionId)).map((r) => r.member_id));

  let members = await inSection();
  for (const id of [reg.parent, reg.kid, teach.parent, teach.kid]) assert.ok(members.has(id), 'registered families, whole family');
  assert.ok(!members.has(elsewhere.kid) && !members.has(elsewhere.parent), 'not another semester\'s');

  // Registering later adds them too.
  await setEnrollment(c1, [reg.kid, late.kid]);
  members = await inSection();
  assert.ok(members.has(late.parent) && members.has(late.kid));

  const detail = await request(app).get(`/main-admin/sections/${sectionId}`).set('Cookie', cookie);
  assert.match(detail.text, new RegExp(`name="autoClassScheduleIds" value="${grid}" checked`));
});
