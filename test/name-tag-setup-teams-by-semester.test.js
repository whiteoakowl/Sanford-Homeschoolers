// A real request: "Make sure name tags, schedules and barcodes in co-op
// admin are also all seperated by semester and semester choice is
// including in the filter button for all design and print options."
// A parent's name tag lists only the printed semester's Setup/Cleanup
// teams - the current semester unless the print Filter picks another.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `name-tag-teams-semester-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `name-tag-teams-semester-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createSemester } = require('../utils/classSchedule');
const { setActiveKioskSemesterId } = require('../utils/kioskSettings');
const { badgeDataForMembers } = require('../utils/nameTagData');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('Name tags list only the chosen (or current) semester\'s Setup/Cleanup teams', async () => {
  const fall = await createSemester('Fall Tags');
  const spring = await createSemester('Spring Tags');
  await setActiveKioskSemesterId(fall.id);
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Tagson') RETURNING id").get()).id;
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active, family_id, is_primary_parent) VALUES ('Pat Tagson', 'tg1', 'parent', 1, ?, 1)").run(fam)).lastInsertRowid;
  for (const [sem, title] of [[fall.id, 'Fall Chairs'], [spring.id, 'Spring Snacks']]) {
    const teamId = (await db.prepare("INSERT INTO setup_teams (day, title, semester_id) VALUES ('monday', ?, ?)").run(title, sem)).lastInsertRowid;
    await db.prepare('INSERT INTO setup_team_members (team_id, member_id) VALUES (?, ?)').run(teamId, parentId);
  }
  const parent = await db.prepare('SELECT * FROM members WHERE id = ?').get(parentId);

  const current = (await badgeDataForMembers([parent]))[parentId];
  assert.equal(current.cleanupTeam, 'Fall Chairs');
  const picked = (await badgeDataForMembers([parent], { semesterId: spring.id }))[parentId];
  assert.equal(picked.cleanupTeam, 'Spring Snacks');

  // The Design/Print form's hidden semesterId reaches the print route.
  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get('/admin/design?tab=print').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const res = await request(app).post('/admin/name-tag/print').type('form').set('Cookie', cookie).send({ memberIds: String(parentId), semesterId: String(spring.id), _csrf: csrfToken });
  assert.equal(res.status, 200);
  assert.match(res.text, /Spring Snacks/);
  assert.doesNotMatch(res.text, /Fall Chairs/);
});
