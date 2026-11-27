// A real bug report: "Parent portal class registration page. It is still
// showing a pill toggle for Monday spring 2026 semester even though I
// delete[d Monday] under the semester settings." Day buttons only come
// from current (not archived) semesters' grids that members can see.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `day-pills-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const cs = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const pills = (html) => [...html.matchAll(/class="day-toggle-option[^"]*" href="\/parent\/classes\?day=(\w+)/g)].map((m) => m[1]);

test('a day removed from a semester, or only on an archived/hidden grid, is not a day button', async () => {
  const spring = await cs.createSemester('Spring 2026');
  const old = await cs.createSemester('Fall 2025');
  await cs.createClassSchedule({ title: 'Spring Mon', dayOfWeek: 'monday', semesterId: spring.id });
  await cs.createClassSchedule({ title: 'Spring Wed', dayOfWeek: 'wednesday', semesterId: spring.id });
  await cs.createClassSchedule({ title: 'Old Fri', dayOfWeek: 'friday', semesterId: old.id });
  await db.prepare('UPDATE semesters SET archived_at = now_text() WHERE id = ?').run(old.id);
  await cs.createClassSchedule({ title: 'Hidden Tue', dayOfWeek: 'tuesday', semesterId: spring.id, visibleToMembers: false });

  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Pills') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Pia Pills', 'PP7', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'pills@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'pills@example.com', password: 'testpassword123' });

  assert.deepEqual(pills((await agent.get('/parent/classes')).text), ['monday', 'wednesday'], 'no archived Friday, no hidden Tuesday');

  // Remove Monday from Spring 2026 (Semester settings > edit days).
  const monday = (await db.prepare("SELECT id FROM class_schedules WHERE semester_id = ? AND day_of_week = 'monday'").get(spring.id)).id;
  await cs.deleteClassSchedule(monday);
  assert.deepEqual(pills((await agent.get('/parent/classes')).text), ['wednesday']);
  assert.deepEqual(pills((await agent.get(`/parent/classes?semesterId=${spring.id}`)).text), ['wednesday']);
});
